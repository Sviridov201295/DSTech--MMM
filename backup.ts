import { z } from 'zod'
import { defaultSettings, schemas, tableNames, type Data } from './database'
import { almaty, hourlyTimes, recordingDeadline, scheduledTimes, shiftInfo } from './domain'
import { db, nowIso, readData } from './journals'
import { demoProfiles, makeDemo } from './demo'

const dataSchema = z.strictObject({
  employees: z.array(schemas.employees),
  shifts: z.array(schemas.shifts),
  shift_members: z.array(schemas.shift_members),
  journals: z.array(schemas.journals),
  journal_entries: z.array(schemas.journal_entries),
  shift_notes: z.array(schemas.shift_notes),
  shift_handovers: z.array(schemas.shift_handovers),
  missing_data_reasons: z.array(schemas.missing_data_reasons),
  audit_logs: z.array(schemas.audit_logs),
  settings: z.array(schemas.settings).max(1),
})
const backupSchema = z.strictObject({ format: z.literal('DSTech-AMM'), version: z.literal(1), createdAt: z.iso.datetime(), data: dataSchema })

function valid(condition: unknown, error: string): asserts condition {
  if (!condition) throw new Error(error)
}
function unique<T>(rows: T[], key: (row: T) => string, table: string) {
  valid(new Set(rows.map(key)).size === rows.length, 'Дублирующиеся записи в ' + table + '.')
}
export function parseBackup(text: string): Data {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new Error('Файл не является корректным JSON.') }
  const result = backupSchema.safeParse(parsed)
  if (!result.success) throw new Error('Неверная структура или версия копии. Поле: ' + result.error.issues[0].path.join('.'))
  const { data } = result.data
  for (const name of tableNames) unique<{ id: string }>(data[name], row => row.id, name)
  const index = <T extends { id: string }>(rows: T[]) => new Map(rows.map(row => [row.id, row]))
  const shifts = index(data.shifts)
  const journals = index(data.journals)
  const employees = index(data.employees)
  const entries = index(data.journal_entries)
  const grouped = <T,>(rows: T[], key: (row: T) => string) => {
    const groups = new Map<string, T[]>()
    for (const row of rows) {
      const id = key(row)
      const group = groups.get(id)
      if (group) group.push(row)
      else groups.set(id, [row])
    }
    return groups
  }
  const members = grouped(data.shift_members, row => row.shiftId)
  const times = grouped(data.journal_entries, row => row.journalId)
  const handovers = grouped(data.shift_handovers, row => row.journalId)
  for (const shift of data.shifts) {
    const expected = shiftInfo(shift.day, shift.type)
    valid(shift.id === expected.id && shift.start === expected.start && shift.end === expected.end, 'Некорректные границы смены.')
  }
  for (const member of data.shift_members) {
    valid(shifts.has(member.shiftId) && employees.has(member.employeeId), 'Некорректный состав бригады.')
  }
  unique(data.journals, row => row.shiftId, 'journals')
  valid(shifts.size === journals.size, 'Для каждой смены необходим журнал.')
  for (const journal of data.journals) {
    const shift = shifts.get(journal.shiftId)
    const crew = members.get(journal.shiftId) ?? []
    valid(shift && crew.some(row => row.employeeId === journal.responsibleId), 'У журнала отсутствует смена или ответственный.')
    unique(crew, row => row.employeeId, 'shift_members')
    unique(crew, row => String(row.order), 'shift_members')
    valid(journal.updatedAt >= journal.createdAt, 'Некорректное время изменения журнала.')
    const rows = times.get(journal.id) ?? []
    unique(rows, row => row.at, 'journal_entries')
    const regular = new Set(rows.filter(row => row.kind === 'hourly').map(row => row.at))
    const allowed = new Set(hourlyTimes(shift))
    valid(scheduledTimes(shift).every(at => regular.has(at)) && [...regular].every(at => allowed.has(at)), 'Некорректное расписание журнала.')
    valid(rows.every(row => row.at >= shift.start && row.at < shift.end), 'Время записи выходит за границы смены.')
    for (const row of rows) {
      if (!row.missingReason) continue
      const deadline = recordingDeadline(shift, row)
      valid(journal.status !== 'ready' && deadline && row.missingReason.authorId === journal.responsibleId
        && almaty(new Date(row.missingReason.at)) >= deadline, 'Некорректная причина отсутствия данных за интервал.')
    }
    const events = handovers.get(journal.id) ?? []
    unique(events, row => row.kind, 'shift_handovers')
    valid(events.length === ({ ready: 0, active: 1, closed: 2 })[journal.status], 'Статус журнала не соответствует приёму и сдаче.')
    valid(events.every(row => row.authorId === journal.responsibleId), 'Некорректный автор приёма или сдачи.')
    const accepted = events.find(row => row.kind === 'accept')
    const closed = events.find(row => row.kind === 'close')
    valid(journal.status === 'ready' || accepted, 'Отсутствует приём смены.')
    valid(!closed || (accepted && closed.at >= accepted.at), 'Некорректное время сдачи смены.')
  }
  for (const row of [...data.journal_entries, ...data.shift_handovers]) valid(journals.has(row.journalId), 'Запись ссылается на отсутствующий журнал.')
  for (const row of data.shift_notes) {
    const journal = journals.get(row.journalId)
    valid(journal && journal.status !== 'ready' && members.get(journal.shiftId)?.some(member => member.employeeId === row.authorId), 'Некорректное примечание смены.')
  }
  unique(data.missing_data_reasons, row => row.journalId, 'missing_data_reasons')
  for (const row of data.missing_data_reasons) valid(journals.get(row.journalId)?.status === 'closed', 'Причина относится к незавершённой смене.')
  for (const row of data.audit_logs) {
    const journal = journals.get(row.journalId)
    const entry = entries.get(row.entryId)
    valid(journal && journal.status !== 'ready' && entry?.journalId === row.journalId
      && employees.has(row.authorId) && row.before !== row.after, 'Некорректная история исправлений.')
    if (journal.status === 'active') {
      const deadline = recordingDeadline(shifts.get(journal.shiftId)!, entry)
      valid(deadline && almaty(new Date(row.at)) >= deadline && row.authorId === journal.responsibleId, 'Некорректное исправление за закрытый интервал.')
    }
  }
  const profile = data.settings[0]?.profileId
  valid(!profile || employees.has(profile), 'Настройки ссылаются на отсутствующий профиль.')
  return data
}

export async function backupText(database = db) {
  return JSON.stringify({ format: 'DSTech-AMM', version: 1, createdAt: nowIso(), data: await readData(database) }, null, 2)
}

async function writeData(data: Data, database: typeof db) {
  for (const name of tableNames) {
    const table = database.table(name)
    await table.clear()
    await table.bulkAdd(data[name])
  }
  if (!data.settings.length) await database.settings.add(defaultSettings)
}
export function restore(text: string, database = db) {
  const data = parseBackup(text)
  return database.transaction('rw', database.tables, () => writeData(data, database))
}
export function resetDemo(database = db) {
  return database.transaction('rw', database.tables, () => writeData(makeDemo(), database))
}
export function initialize(database = db) {
  return database.transaction('rw', database.tables, async () => {
    for (const { id, name, oldName } of demoProfiles) {
      const employee = await database.employees.get(id)
      if (employee?.name === oldName) await database.employees.update(id, { name })
    }
    if (await database.settings.get('app')) return
    if (await database.journals.count()) await database.settings.add(defaultSettings)
    else await writeData(makeDemo(), database)
  })
}
