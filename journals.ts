import {
  almaty, blankValues, scheduledTimes, missingIn, operationAt, previousShift, nextShift, recordingDeadline, recordingPeriod, requiredText,
  shiftInfo, value, type Field, type ShiftType, type Value,
} from './domain'
import { JournalDatabase, defaultSettings, tableNames, type Data, type Entry, type Journal, type Settings } from './database'

export const db = new JournalDatabase()
const uuid = () => crypto.randomUUID()
export const nowIso = () => new Date().toISOString()

function journalTableEntries(shift: ReturnType<typeof shiftInfo>, entries: Entry[]) {
  const schedule = new Set(scheduledTimes(shift))
  return entries.filter(entry => entry.kind === 'extra' || schedule.has(entry.at))
}

export async function readData(database = db): Promise<Data> {
  return database.transaction('r', database.tables, async () => {
    const rows = await Promise.all(tableNames.map(name => database.table(name).toArray()))
    return Object.fromEntries(tableNames.map((name, i) => [name, rows[i]])) as Data
  })
}

export function journalView(data: Data, journal: Journal) {
  const shift = data.shifts.find(row => row.id === journal.shiftId)!
  const name = (id: string) => data.employees.find(person => person.id === id)!.name
  const members = data.shift_members.filter(row => row.shiftId === shift.id).sort((a, b) => a.order - b.order)
  const rows = data.journal_entries.filter(row => row.journalId === journal.id).sort((a, b) => a.at.localeCompare(b.at))
  const entries = journalTableEntries(shift, rows)
  const audit = data.audit_logs.filter(row => row.journalId === journal.id).sort((a, b) => a.at.localeCompare(b.at))
  const legacyEntries = rows.filter(row => !entries.includes(row)
    && (Object.values(row.values).some(value => value !== null) || audit.some(change => change.entryId === row.id)))
  const incoming = data.shift_handovers.find(row => row.kind === 'accept' && row.journalId === journal.id)
  const outgoing = data.shift_handovers.find(row => row.kind === 'close' && row.journalId === journal.id)
  const next = data.journals.find(row => row.shiftId === nextShift(shift).id)
  const intervalReasons = entries.flatMap(entry => {
    const deadline = recordingDeadline(shift, entry)
    return entry.missingReason && deadline
      ? [{ ...entry.missingReason, entryId: entry.id, period: recordingPeriod(entry.at, deadline) }]
      : []
  })
  return {
    journal, shift, members, name, entries, legacyEntries, incoming, outgoing,
    responsible: name(journal.responsibleId),
    notes: data.shift_notes.filter(row => row.journalId === journal.id).sort((a, b) => a.at.localeCompare(b.at)),
    audit, intervalReasons,
    reason: data.missing_data_reasons.find(row => row.journalId === journal.id)?.text,
    nextAcceptance: data.shift_handovers.find(row => row.kind === 'accept' && row.journalId === next?.id),
  }
}
export type JournalView = ReturnType<typeof journalView>

export class JournalService {
  constructor(readonly database = db, private readonly clock = nowIso) {}

  private transaction<T>(action: () => Promise<T>) {
    return this.database.transaction('rw', this.database.tables, action)
  }

  private async requireJournal(id: string, status: Journal['status']) {
    const journal = await this.database.journals.get(id)
    if (!journal || journal.status !== status) throw new Error('Журнал изменился. Проверьте его текущий статус.')
    return journal
  }

  private async actor() {
    const id = (await this.database.settings.get('app'))?.profileId
    if (!id || !await this.database.employees.get(id)) throw new Error('Выберите локальный профиль сотрудника.')
    return id
  }

  private async responsible(journal: Journal) {
    const authorId = await this.actor()
    if (authorId !== journal.responsibleId) throw new Error('Выберите профиль ответственного сотрудника.')
    return authorId
  }

  private touch(id: string, at = this.clock()) {
    return this.database.journals.update(id, { updatedAt: at })
  }

  async create(day: string, type: ShiftType, names: string[], responsibleIndex: number) {
    const shift = shiftInfo(day, type)
    const crew = names.map(name => requiredText(name, 'Заполните ФИО каждого члена бригады.').replace(/\s+/g, ' '))
    const normalized = (name: string) => name.toLocaleLowerCase('ru')
    if (new Set(crew.map(normalized)).size !== crew.length) throw new Error('ФИО в составе бригады повторяются.')
    if (!crew[responsibleIndex]) throw new Error('Выберите ответственного из состава бригады.')
    return this.transaction(async () => {
      const database = this.database
      if (await database.shifts.get(shift.id)) throw new Error('Журнал для этой смены уже существует.')
      const existing = await database.employees.toArray()
      const members = crew.map(name => existing.find(person => normalized(person.name) === normalized(name)) ?? { id: uuid(), name })
      const id = uuid()
      const at = this.clock()
      const responsibleId = members[responsibleIndex].id
      await database.employees.bulkPut(members)
      await database.shifts.add(shift)
      await database.shift_members.bulkAdd(members.map((person, order) => ({
        id: uuid(), shiftId: shift.id, employeeId: person.id, order,
      })))
      await database.journals.add({ id, shiftId: shift.id, responsibleId, status: 'ready', createdAt: at, updatedAt: at })
      await database.journal_entries.bulkAdd(scheduledTimes(shift).map(hour => ({
        id: uuid(), journalId: id, at: hour, kind: 'hourly', values: blankValues(),
      })))
      const settings = await database.settings.get('app') ?? defaultSettings
      if (!settings.profileId) await database.settings.put({ ...settings, profileId: responsibleId })
      return id
    })
  }

  accept(id: string, note: string, reviewed: boolean) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'ready')
      const authorId = await this.responsible(journal)
      const shift = (await this.database.shifts.get(journal.shiftId))!
      const preceding = await this.database.journals.where('shiftId').equals(previousShift(shift).id).first()
      if (preceding && !reviewed) throw new Error('Подтвердите ознакомление с предыдущей сменой.')
      const text = requiredText(note, 'Опишите фактическое состояние печи.')
      const at = this.clock()
      await this.database.shift_handovers.add({ id: uuid(), journalId: id, kind: 'accept', text, authorId, at })
      await this.database.journals.update(id, { status: 'active', updatedAt: at })
    })
  }

  saveCell(id: string, entryId: string, field: Field, input: Value, expected: Value) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'active')
      await this.responsible(journal)
      const entry = await this.database.journal_entries.get(entryId)
      if (!entry || entry.journalId !== id) throw new Error('Строка недоступна.')
      if (entry.values[field] === input) return
      const shift = (await this.database.shifts.get(journal.shiftId))!
      const deadline = recordingDeadline(shift, entry)
      const at = this.clock()
      const current = almaty(new Date(at))
      if (deadline && current < entry.at) throw new Error('Интервал заполнения ещё не начался.')
      if (deadline && current >= deadline) throw new Error('Интервал ' + recordingPeriod(entry.at, deadline) + ' закрыт для заполнения.')
      if (entry.values[field] !== expected) throw new Error('Ячейка уже изменена в другом окне.')
      entry.values[field] = value.parse(input)
      await this.database.journal_entries.put(entry)
      await this.touch(id, at)
    })
  }

  saveMissingReason(id: string, entryId: string, reason: string) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'active')
      const authorId = await this.responsible(journal)
      const shift = (await this.database.shifts.get(journal.shiftId))!
      const entry = await this.database.journal_entries.get(entryId)
      if (!entry || entry.journalId !== id) throw new Error('Строка недоступна.')
      const deadline = recordingDeadline(shift, entry)
      const at = this.clock()
      if (!deadline || almaty(new Date(at)) < deadline || !missingIn(entry.values).length) {
        throw new Error('Причина требуется для незаполненного интервала после его закрытия.')
      }
      if (entry.missingReason) throw new Error('Причина для этого интервала уже сохранена.')
      const text = requiredText(reason, 'Укажите причину отсутствия данных.')
      await this.database.journal_entries.update(entry.id, { missingReason: { text, authorId, at } })
      await this.touch(id, at)
    })
  }

  addEntry(id: string, clock: string) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'active')
      await this.responsible(journal)
      const shift = (await this.database.shifts.get(journal.shiftId))!
      const at = operationAt(shift, clock)
      const table = this.database.journal_entries
      const existing = await table.where('[journalId+at]').equals([id, at]).first()
      if (existing) {
        const legacy = journalTableEntries(shift, [existing]).length === 0
        if (!legacy || Object.values(existing.values).some(value => value !== null)) {
          throw new Error('Запись на это время уже существует.')
        }
        await table.update(existing.id, { kind: 'extra' })
      } else {
        await table.add({ id: uuid(), journalId: id, at, kind: 'extra', values: blankValues() })
      }
      await this.touch(id)
    })
  }

  removeEntry(id: string, entryId: string) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'active')
      await this.responsible(journal)
      const entry = await this.database.journal_entries.get(entryId)
      if (!entry || entry.journalId !== id || entry.kind !== 'extra') throw new Error('Удалить можно только дополнительную строку.')
      await this.database.journal_entries.delete(entryId)
      await this.touch(id)
    })
  }

  addNote(id: string, note: string) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'active')
      const authorId = await this.actor()
      if (!await this.database.shift_members.where('[shiftId+employeeId]').equals([journal.shiftId, authorId]).count()) {
        throw new Error('Для примечания выберите профиль члена бригады.')
      }
      const text = requiredText(note, 'Введите текст примечания.')
      const at = this.clock()
      await this.database.shift_notes.add({ id: uuid(), journalId: id, text, at, authorId })
      await this.touch(id, at)
    })
  }

  close(id: string, note: string, reason: string) {
    return this.transaction(async () => {
      const journal = await this.requireJournal(id, 'active')
      const authorId = await this.responsible(journal)
      const text = requiredText(note, 'Заполните итоговое примечание.')
      const shift = (await this.database.shifts.get(journal.shiftId))!
      const entries = await this.database.journal_entries.where('journalId').equals(id).toArray()
      const at = this.clock()
      const current = almaty(new Date(at))
      const missing = journalTableEntries(shift, entries).filter(entry => !entry.missingReason && missingIn(entry.values).length)
      for (const entry of missing) {
        const deadline = recordingDeadline(shift, entry)
        if (deadline && current >= deadline) {
          throw new Error('Укажите причину отсутствия данных за ' + recordingPeriod(entry.at, deadline) + '.')
        }
      }
      if (missing.length) {
        await this.database.missing_data_reasons.add({
          id: uuid(), journalId: id, text: requiredText(reason, 'Укажите причину отсутствия данных.'),
        })
      }
      await this.database.shift_handovers.add({ id: uuid(), journalId: id, kind: 'close', text, authorId, at })
      await this.database.journals.update(id, { status: 'closed', updatedAt: at })
    })
  }

  correct(id: string, entryId: string, field: Field, input: Value, expected: Value, why: string) {
    return this.transaction(async () => {
      const journal = await this.database.journals.get(id)
      if (!journal || journal.status === 'ready') throw new Error('Журнал изменился. Проверьте его текущий статус.')
      const authorId = journal.status === 'active' ? await this.responsible(journal) : await this.actor()
      const reason = requiredText(why, 'Укажите причину исправления.')
      const entry = await this.database.journal_entries.get(entryId)
      if (!entry || entry.journalId !== id) throw new Error('Строка недоступна.')
      const at = this.clock()
      if (journal.status === 'active') {
        const shift = (await this.database.shifts.get(journal.shiftId))!
        const deadline = recordingDeadline(shift, entry)
        if (!deadline || almaty(new Date(at)) < deadline) throw new Error('Интервал ещё не закрыт для заполнения.')
      }
      const before = entry.values[field]
      const after = value.parse(input)
      if (before !== expected) throw new Error('Ячейка уже исправлена. Откройте её заново.')
      if (before === after) throw new Error('Новое значение совпадает с текущим.')
      await this.database.audit_logs.add({ id: uuid(), journalId: id, entryId, field, before, after, at, authorId, reason })
      entry.values[field] = after
      await this.database.journal_entries.put(entry)
      await this.touch(id, at)
    })
  }

  updateSettings(change: Partial<Omit<Settings, 'id'>>) {
    return this.transaction(async () => {
      if (change.profileId && !await this.database.employees.get(change.profileId)) throw new Error('Профиль недоступен.')
      await this.database.settings.put({ ...defaultSettings, ...await this.database.settings.get('app'), ...change })
    })
  }
}

export const journals = new JournalService()
