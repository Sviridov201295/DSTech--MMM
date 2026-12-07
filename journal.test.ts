import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { JournalDatabase } from '../src/database'
import { almaty, blankValues, hourlyTimes, nextShift, operationAt, parseValue, previousShift, recordingDeadline, scheduledTimes, shiftAt, shiftInfo } from '../src/domain'
import { JournalService, journalView, readData } from '../src/journals'
import { backupText, initialize, parseBackup, resetDemo, restore } from '../src/backup'
import { makeWorkbook } from '../src/export'

describe('Смены в Asia/Almaty', () => {
  it('относит полночь и 07:59 к ночной смене, а 08:00 к дневной', () => {
    expect(almaty(new Date('2026-11-27T19:00:00Z'))).toBe('2026-11-28T00:00:00')
    const night = shiftInfo('2026-11-27', 'night')
    expect(shiftAt('2026-11-28T00:00')).toEqual(night)
    expect(shiftAt('2026-11-28T07:59')).toEqual(night)
    expect(shiftAt('2026-11-28T08:00')).toEqual(nextShift(night))
    expect(shiftAt('2026-11-27T19:59')).toEqual(previousShift(night))
    expect(shiftAt('2026-11-27T20:00')).toEqual(night)
    expect(operationAt(night, '00:35')).toBe('2026-11-28T00:35')
    expect(() => operationAt(night, '08:00')).toThrow()
  })
  it('создаёт по шесть заданных строк на дневную и ночную смены на границе года', () => {
    const day = scheduledTimes(shiftInfo('2026-12-31', 'day'))
    const night = scheduledTimes(shiftInfo('2026-12-31', 'night'))
    expect(day.map(at => at.slice(11))).toEqual(['09:00', '11:00', '13:00', '15:00', '17:00', '18:00'])
    expect(night).toEqual([
      '2026-12-31T21:00', '2026-12-31T23:00', '2027-01-01T01:00',
      '2027-01-01T03:00', '2027-01-01T05:00', '2027-01-01T06:00',
    ])
    const nightShift = shiftInfo('2026-12-31', 'night')
    expect(recordingDeadline(nightShift, { at: night[1], kind: 'hourly' })).toBe('2027-01-01T01:00')
    expect(recordingDeadline(nightShift, { at: night[5], kind: 'hourly' })).toBe('2027-01-01T08:00')
  })
  it('сохраняет числовые значения, ноль, текст и пустоту', () => {
    expect(['0', ' 12,5 ', ' ', 'контроль'].map(parseValue)).toEqual([0, 12.5, null, 'контроль'])
  })
})

describe('Локальные журналы', () => {
  let database: JournalDatabase
  let service: JournalService
  let current: string
  const crew = ['Сотрудник Тестовый Первый', 'Сотрудник Тестовый Второй']
  beforeEach(() => {
    database = new JournalDatabase(crypto.randomUUID())
    current = '2026-11-27T08:00'
    service = new JournalService(database, () => new Date(current + '+05:00').toISOString())
  })
  afterEach(async () => { await database.delete() })

  it('проверяет бригаду и ответственного и блокирует параллельные дубликаты', async () => {
    await expect(service.create('2026-11-27', 'day', [' '], 0)).rejects.toThrow()
    await expect(service.create('2026-11-27', 'day', crew, 3)).rejects.toThrow()
    const results = await Promise.allSettled([
      service.create('2026-11-27', 'day', crew, 1), service.create('2026-11-27', 'day', crew, 1),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await database.shift_members.count()).toBe(2)
    expect(await database.journal_entries.count()).toBe(6)
    const [row] = await database.journals.toArray()
    expect((await database.employees.get(row.responsibleId))?.name).toBe(crew[1])
  })

  it.each([
    { type: 'day', oldClock: '08:00', extraClock: '10:00' },
    { type: 'night', oldClock: '20:00', extraClock: '22:00' },
  ] as const)('сохраняет заполненные строки из старой копии для смены $type и сдаёт её по новому расписанию', async ({ type, oldClock, extraClock }) => {
    const journalId = await service.create('2026-11-27', type, crew, 0)
    await service.accept(journalId, 'Смена принята.', false)
    const shift = shiftInfo('2026-11-27', type)
    const scheduled = new Set(scheduledTimes(shift))
    for (const at of hourlyTimes(shift).filter(at => !scheduled.has(at))) {
      const values = blankValues()
      if (at.endsWith(oldClock)) values.charge = 4
      await database.journal_entries.add({ id: at, journalId, at, kind: 'hourly', values })
    }
    const backup = await backupText(database)
    await restore(backup, database)
    const data = await readData(database)
    const view = journalView(data, data.journals[0])
    expect(view.entries.map(entry => entry.at)).toEqual([...scheduled])
    expect(view.legacyEntries.map(entry => entry.values.charge)).toEqual([4])
    await expect(service.addEntry(journalId, oldClock)).rejects.toThrow('уже существует')
    await service.addEntry(journalId, extraClock)
    const withExtra = parseBackup(await backupText(database))
    const extra = journalView(withExtra, withExtra.journals[0]).entries.find(entry => entry.at.endsWith(extraClock))
    expect(extra).toMatchObject({ kind: 'extra' })
    await service.removeEntry(journalId, extra!.id)
    for (const entry of view.entries) {
      current = entry.at
      for (const field of Object.keys(entry.values) as Array<keyof typeof entry.values>) {
        await service.saveCell(journalId, entry.id, field, 0, null)
      }
    }
    await service.close(journalId, 'Смена сдана.', '')
  })

  it('закрывает строку 09:00 ровно в 11:00 и требует отдельную причину от ответственного', async () => {
    const journalId = await service.create('2026-11-27', 'day', crew, 0)
    await service.accept(journalId, 'Смена принята.', false)
    const [first, second] = await database.journal_entries.where('journalId').equals(journalId).sortBy('at')
    await expect(service.saveCell(journalId, first.id, 'tap', 0, null)).rejects.toThrow('ещё не начался')
    current = '2026-11-27T10:59:59'
    await service.saveCell(journalId, first.id, 'tap', 0, null)
    await expect(service.saveMissingReason(journalId, first.id, 'Нет замера.')).rejects.toThrow('после его закрытия')
    current = '2026-11-27T11:00:00'
    await expect(service.saveCell(journalId, first.id, 'ore', 4, null)).rejects.toThrow('09:00–11:00')
    await service.saveCell(journalId, second.id, 'ore', 4, null)
    await expect(service.close(journalId, 'Передано.', 'Общая причина.')).rejects.toThrow('09:00–11:00')
    const journal = (await database.journals.get(journalId))!
    const other = (await database.employees.toArray()).find(person => person.id !== journal.responsibleId)!
    await service.updateSettings({ profileId: other.id })
    await expect(service.saveMissingReason(journalId, first.id, 'Нет замера.')).rejects.toThrow('ответственного')
    await service.updateSettings({ profileId: journal.responsibleId })
    await expect(service.saveMissingReason(journalId, first.id, '  ')).rejects.toThrow('Укажите причину')
    await service.saveMissingReason(journalId, first.id, 'Не поступили показания.')
    await expect(service.saveMissingReason(journalId, first.id, 'Другая причина.')).rejects.toThrow('уже сохранена')
    await expect(service.saveCell(journalId, first.id, 'ore', 4, null)).rejects.toThrow('закрыт')
    const data = parseBackup(await backupText(database))
    const view = journalView(data, data.journals[0])
    expect(view.intervalReasons).toMatchObject([{ period: '09:00–11:00', text: 'Не поступили показания.', authorId: journal.responsibleId }])
    const sheet = strFromU8(unzipSync(makeWorkbook(view))['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('Пропуск 09:00–11:00')
    expect(sheet).toContain('Не поступили показания.')
    await service.close(journalId, 'Передано.', 'Остальные интервалы ещё не истекли.')
  })

  it('даёт ответственному исправить закрытый интервал с обязательной причиной', async () => {
    const journalId = await service.create('2026-11-27', 'day', crew, 0)
    await service.accept(journalId, 'Смена принята.', false)
    const [first, second] = await database.journal_entries.where('journalId').equals(journalId).sortBy('at')
    const journal = (await database.journals.get(journalId))!
    const other = (await database.employees.toArray()).find(person => person.id !== journal.responsibleId)!
    current = '2026-11-27T10:59:59'
    await service.saveCell(journalId, first.id, 'ore', 0, null)
    await expect(service.correct(journalId, first.id, 'ore', 5, 0, 'Сверка.')).rejects.toThrow('ещё не закрыт')
    current = '2026-11-27T11:00:00'
    await expect(service.correct(journalId, second.id, 'ore', 5, null, 'Сверка.')).rejects.toThrow('ещё не закрыт')
    await expect(service.correct(journalId, first.id, 'ore', 5, 0, '   ')).rejects.toThrow('причину')
    await service.updateSettings({ profileId: other.id })
    await expect(service.correct(journalId, first.id, 'ore', 5, 0, 'Сверка.')).rejects.toThrow('ответственного')
    expect(await database.audit_logs.count()).toBe(0)
    await service.updateSettings({ profileId: journal.responsibleId })
    await service.correct(journalId, first.id, 'ore', 5, 0, 'Сверка.')
    await expect(service.correct(journalId, first.id, 'ore', 6, 0, 'Другая сверка.')).rejects.toThrow('уже исправлена')

    await restore(await backupText(database), database)
    expect(await database.journals.get(journalId)).toMatchObject({ status: 'active' })
    expect(await database.journal_entries.get(first.id)).toMatchObject({ values: { ore: 5 } })
    expect(await database.audit_logs.toArray()).toMatchObject([{
      entryId: first.id, field: 'ore', before: 0, after: 5, authorId: journal.responsibleId, reason: 'Сверка.',
    }])
  })

  it('добавляет, сохраняет и удаляет дополнительную дневную запись', async () => {
    const journalId = await service.create('2026-11-27', 'day', crew, 0)
    await service.accept(journalId, 'Смена принята.', false)
    await expect(service.addEntry(journalId, '07:59')).rejects.toThrow('в пределах смены')
    await expect(service.addEntry(journalId, '09:00')).rejects.toThrow('уже существует')
    await service.addEntry(journalId, '09:30')
    await expect(service.addEntry(journalId, '09:30')).rejects.toThrow('уже существует')
    const data = parseBackup(await backupText(database))
    const view = journalView(data, data.journals[0])
    expect(view.entries).toHaveLength(7)
    const extra = view.entries[1]
    expect(extra).toMatchObject({ at: '2026-11-27T09:30', kind: 'extra' })
    await service.saveCell(journalId, extra.id, 'charge', 3, null)
    expect((await database.journal_entries.get(extra.id))?.values.charge).toBe(3)
    await service.removeEntry(journalId, extra.id)
    expect(await database.journal_entries.count()).toBe(6)
  })

  it('проводит приём, заполнение, передачу, следующую смену и исправление', async () => {
    current = '2026-11-27T20:00'
    const nightId = await service.create('2026-11-27', 'night', crew, 0)
    const rows = await database.journal_entries.where('journalId').equals(nightId).sortBy('at')
    const entry = rows[4]
    await expect(service.saveCell(nightId, entry.id, 'ore', 0, null)).rejects.toThrow()
    await expect(service.accept(nightId, ' ', false)).rejects.toThrow()
    await service.accept(nightId, 'Печь осмотрена.', false)
    const member = (await database.employees.toArray()).find(person => person.name === crew[1])!
    await service.updateSettings({ profileId: member.id })
    await service.addNote(nightId, 'Сверена сменная запись.')
    await expect(service.saveCell(nightId, entry.id, 'ore', 0, null)).rejects.toThrow('ответственного')
    const responsible = (await database.journals.get(nightId))!.responsibleId
    await service.updateSettings({ profileId: responsible })
    current = '2026-11-28T05:30'
    await service.saveCell(nightId, entry.id, 'ore', 0, null)
    await expect(service.saveCell(nightId, entry.id, 'ore', 5, null)).rejects.toThrow('другом окне')
    await service.addEntry(nightId, '00:35')
    await expect(service.addEntry(nightId, '00:35')).rejects.toThrow('уже существует')
    await expect(service.removeEntry(nightId, entry.id)).rejects.toThrow()
    const sorted = await database.journal_entries.where('journalId').equals(nightId).sortBy('at')
    expect(sorted[2].at).toBe('2026-11-28T00:35')
    await service.removeEntry(nightId, sorted[2].id)
    expect(await database.journal_entries.count()).toBe(6)
    database.close()
    await database.open()
    expect((await database.journal_entries.get(entry.id))?.values.ore).toBe(0)
    await expect(service.close(nightId, '', 'Причина')).rejects.toThrow('итоговое')
    await expect(service.close(nightId, 'Передано.', '')).rejects.toThrow('причину')
    for (const overdue of rows.slice(0, 4)) {
      await service.saveMissingReason(nightId, overdue.id, 'Замер не поступил.')
    }
    await service.close(nightId, 'Передано дневной бригаде.', 'Часть показателей отсутствует.')
    const nextId = await service.create('2026-11-28', 'day', crew, 1)
    await service.updateSettings({ profileId: member.id })
    await expect(service.accept(nextId, 'Рабочее место принято.', false)).rejects.toThrow('ознакомление')
    await service.accept(nextId, 'Рабочее место принято.', true)
    await expect(service.correct(nightId, entry.id, 'ore', 7, 0, '')).rejects.toThrow('причину')
    await service.correct(nightId, entry.id, 'ore', 7, 0, 'Повторная сверка.')
    await expect(service.saveCell(nightId, entry.id, 'ore', 17, 7)).rejects.toThrow()
    const data = await readData(database)
    const view = journalView(data, data.journals.find(row => row.id === nightId)!)
    expect(view.nextAcceptance?.authorId).toBe(member.id)
    expect(view.outgoing?.text).toBe('Передано дневной бригаде.')
    expect(view.reason).toBe('Часть показателей отсутствует.')
    expect(view.notes[0].authorId).toBe(member.id)
    expect(view.audit[0]).toMatchObject({ before: 0, after: 7, authorId: member.id, field: 'ore', entryId: entry.id })
    expect(view.entries[4].values.ore).toBe(7)
    expect(parseBackup(await backupText(database))).toEqual(data)
  })

  it('восстанавливает демо и атомарно заменяет данные после проверки резервной копии', async () => {
    await initialize(database)
    const original = await readData(database)
    expect(original.journals.map(row => row.status).sort()).toEqual(['active', 'closed', 'closed'])
    const backup = await backupText(database)
    await service.updateSettings({ theme: 'dark' })
    const broken = JSON.parse(backup)
    broken.data.journal_entries[0].journalId = 'несуществующий'
    expect(() => restore(JSON.stringify(broken), database)).toThrow()
    expect((await database.settings.get('app'))?.theme).toBe('dark')
    await restore(backup, database)
    expect(await readData(database)).toEqual(original)
    await resetDemo(database)
    expect(await database.audit_logs.count()).toBe(1)
  })

  it('выгружает двухуровневую шапку, нули как числа и примечания в XLSX', async () => {
    await resetDemo(database)
    const data = await readData(database)
    const view = journalView(data, data.journals.find(row => row.status === 'closed')!)
    const files = unzipSync(makeWorkbook(view))
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('ref="D8:G8"')
    expect(sheet).toContain('ref="A8:A9"')
    expect(sheet).toContain('<v>0</v>')
    expect(sheet).toContain('Итоговое примечание')
    expect(sheet).toContain('Колоша')
    expect(sheet.indexOf('Руда')).toBeLessThan(sheet.indexOf('Кокс'))
    expect(sheet.indexOf('Кокс')).toBeLessThan(sheet.indexOf('Стружка'))
    expect(sheet.indexOf('Стружка')).toBeLessThan(sheet.indexOf('Магнетит'))
  })

  it('переименовывает старые демонстрационные профили и сохраняет журналы', async () => {
    await initialize(database)
    await database.employees.update('demo-1', { name: 'Северова Яна Романовна' })
    await database.employees.update('demo-2', { name: 'Переименованный профиль' })
    await database.employees.add({ id: 'custom', name: 'Северова Яна Романовна' })
    const journals = await database.journals.toArray()

    await initialize(database)

    expect((await database.employees.get('demo-1'))?.name).toBe('Роман Романыч')
    expect((await database.employees.get('demo-2'))?.name).toBe('Переименованный профиль')
    expect((await database.employees.get('custom'))?.name).toBe('Северова Яна Романовна')
    expect(await database.journals.toArray()).toEqual(journals)
  })
})
