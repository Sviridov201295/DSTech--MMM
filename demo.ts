import { almaty, blankValues, columns, scheduledTimes, previousShift, shiftAt } from './domain'
import type { Data } from './database'

export const demoProfiles = [
  { id: 'demo-1', name: 'Роман Романыч', oldName: 'Северова Яна Романовна' },
  { id: 'demo-2', name: 'Артем Артёмыч', oldName: 'Липов Артём Вадимович' },
  { id: 'demo-3', name: 'Иван Иваныч', oldName: 'Ветрова Нина Олеговна' },
  { id: 'demo-4', name: 'Мирон Мироныч', oldName: 'Берестов Мирон Павлович' },
]

export function makeDemo(now = new Date()): Data {
  const current = shiftAt(almaty(now))
  const previous = previousShift(current)
  const oldest = previousShift(previous)
  const employees = demoProfiles.map(({ id, name }) => ({ id, name }))
  const data: Data = {
    employees, shifts: [oldest, previous, current], shift_members: [], journals: [], journal_entries: [],
    shift_notes: [], shift_handovers: [], missing_data_reasons: [], audit_logs: [],
    settings: [{ id: 'app', theme: 'system', profileId: 'demo-1' }],
  }
  for (const [i, shift] of data.shifts.entries()) {
    const journalId = 'demo-' + shift.id + '-' + crypto.randomUUID()
    const closed = i < 2
    const responsible = closed ? employees[i + 2] : employees[0]
    const crew = closed ? [responsible, employees[1]] : employees.slice(0, 3)
    const clockOffset = Date.parse(almaty(now) + 'Z') - now.getTime()
    const instant = (local: string, delay = 0) => new Date(Math.min(now.getTime(), Date.parse(local + 'Z') - clockOffset + delay)).toISOString()
    const start = instant(shift.start)
    const end = closed ? instant(shift.end) : now.toISOString()
    data.journals.push({
      id: journalId, shiftId: shift.id, responsibleId: responsible.id, status: closed ? 'closed' : 'active',
      createdAt: start, updatedAt: i === 0 ? now.toISOString() : end,
    })
    crew.forEach((person, order) => data.shift_members.push({ id: journalId + '-' + order, shiftId: shift.id, employeeId: person.id, order }))
    for (const [row, at] of scheduledTimes(shift).entries()) {
      const values = blankValues()
      if (closed || at < almaty(now).slice(0, 13) + ':00') {
        const sample = [row % 3 === 0 ? 0 : row + 14, 2 + row % 4, 84 + row * 2, 19 + row % 5, 7 + row % 3, 12 + row % 6, 35 + row % 5, 31 + row % 5]
        columns.forEach((column, index) => { values[column.key] = sample[index] })
      }
      if (i === 1 && row === 4) values.coke = null
      data.journal_entries.push({ id: journalId + '-row-' + row, journalId, at, kind: 'hourly', values })
    }
    data.shift_handovers.push({
      id: journalId + '-accept', journalId, kind: 'accept', at: instant(shift.start, 120_000),
      authorId: responsible.id, text: 'Состояние печи осмотрено. Замечания предыдущей бригады приняты к сведению.',
    })
    data.shift_notes.push({
      id: journalId + '-note', journalId, at: instant(shift.start, 1_500_000), authorId: responsible.id,
      text: closed ? 'Выполнен обход рабочего места. Данные сверены с записью бригады.' : 'Рабочее место принято. Начато заполнение журнала.',
    })
    if (closed) {
      data.shift_handovers.push({
        id: journalId + '-close', journalId, kind: 'close', at: end, authorId: responsible.id,
        text: i === 1 ? 'Рабочее место передано. Проверить отметку об отсутствующей записи по коксу.' : 'Рабочее место передано, дополнительных замечаний нет.',
      })
    }
    if (i === 1) data.missing_data_reasons.push({ id: journalId + '-reason', journalId, text: 'Показатель по коксу в указанном часу не удалось сверить с записью оператора.' })
    if (i === 0) data.audit_logs.push({
      id: journalId + '-audit', journalId, entryId: journalId + '-row-0', field: 'ore',
      before: 48, after: 84, at: now.toISOString(), authorId: responsible.id, reason: 'Исправлена перестановка цифр после сверки записи.',
    })
  }
  return data
}
