import { z } from 'zod'

export const zone = 'Asia/Almaty'
export const shiftType = z.enum(['day', 'night'])
export type ShiftType = z.infer<typeof shiftType>
export const shiftLabels = { day: 'Дневная', night: 'Ночная' }
export const statusLabels = { ready: 'Ожидает приёма', active: 'В работе', closed: 'Завершён' }
export const columns = [
  { key: 'tap', label: 'Выпуск', required: true },
  { key: 'charge', label: 'Колоша', required: true },
  { key: 'ore', label: 'Руда', required: true },
  { key: 'coke', label: 'Кокс', required: true },
  { key: 'chips', label: 'Стружка', required: true },
  { key: 'magnetite', label: 'Магнетит', required: true },
  { key: 'before', label: 'Отметка до', required: true },
  { key: 'after', label: 'Отметка после', required: true },
] as const
export type Field = typeof columns[number]['key']
export const field = z.enum(columns.map(column => column.key) as [Field, ...Field[]])
export const value = z.union([z.number(), z.string().trim().min(1), z.null()])
export type Value = z.infer<typeof value>
export const date = z.iso.date()
export const operationTime = z.string().refine(text => date.safeParse(text.slice(0, 10)).success && /^T(?:[01]\d|2[0-3]):[0-5]\d$/.test(text.slice(10)))

const localFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
export const almaty = (instant = new Date()) => localFormatter.format(instant).replace(' ', 'T')
const civilFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
})
const weekdayFormatter = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', weekday: 'long' })
export const displayDate = (day: string) => civilFormatter.format(new Date(day + 'T12:00Z'))
export const weekday = (day: string) => weekdayFormatter.format(new Date(day + 'T12:00Z'))
export const shortDate = (day: string) => day.slice(0, 10).split('-').reverse().join('.')
export const stamp = (iso: string) => {
  const local = almaty(new Date(iso))
  return shortDate(local) + ' ' + local.slice(11)
}
export const time = (local: string) => local.slice(11, 16)

function civilAdd(local: string, hours: number) {
  return new Date(Date.parse(local + 'Z') + hours * 3_600_000).toISOString().slice(0, 16)
}
export function shiftInfo(day: string, type: ShiftType) {
  const start = date.parse(day) + (type === 'day' ? 'T08:00' : 'T20:00')
  return { id: day + '-' + type, day, type, start, end: civilAdd(start, 12) }
}
export type Shift = ReturnType<typeof shiftInfo>
export function shiftAt(local: string) {
  const hour = Number(local.slice(11, 13))
  const day = local.slice(0, 10)
  if (hour < 8) return shiftInfo(civilAdd(day + 'T00:00', -24).slice(0, 10), 'night')
  return shiftInfo(day, hour < 20 ? 'day' : 'night')
}
export const previousShift = (shift: Shift) => shiftAt(civilAdd(shift.start, -12))
export const nextShift = (shift: Shift) => shiftAt(shift.end)
export const hourlyTimes = (shift: Shift) => Array.from({ length: 12 }, (_, i) => civilAdd(shift.start, i))
export const scheduledTimes = (shift: Shift) => [1, 3, 5, 7, 9, 10].map(hours => civilAdd(shift.start, hours))
export function recordingDeadline(shift: Shift, entry: { kind: 'hourly' | 'extra'; at: string }) {
  if (entry.kind === 'extra') return
  const schedule = scheduledTimes(shift)
  const index = schedule.indexOf(entry.at)
  if (index >= 0) return schedule[index + 1] ?? shift.end
}
export const recordingPeriod = (start: string, end: string) => time(start) + '–' + time(end)
export function shiftPeriod(shift: Shift) {
  return shift.type === 'night'
    ? shortDate(shift.start) + ' ' + time(shift.start) + ' — ' + shortDate(shift.end) + ' ' + time(shift.end)
    : time(shift.start) + '–' + time(shift.end)
}
export function operationAt(shift: Shift, clock: string) {
  const day = shift.type === 'night' && clock < '08:00' ? shift.end.slice(0, 10) : shift.day
  const local = day + 'T' + clock
  if (!operationTime.safeParse(local).success || local < shift.start || local >= shift.end) {
    throw new Error('Укажите время в пределах смены.')
  }
  return local
}
export const blankValues = () => Object.fromEntries(columns.map(({ key }) => [key, null])) as Record<Field, Value>
export function parseValue(text: string): Value {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(trimmed)) {
    const number = Number(trimmed.replace(',', '.'))
    if (Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER) return number
  }
  return trimmed
}
export const displayValue = (input: Value) => input === null ? '' : String(input)
export function missingIn(values: Record<Field, Value>) {
  return columns.filter(column => column.required && values[column.key] === null)
}
export const requiredText = (text: string, error: string) => {
  const trimmed = text.trim()
  if (!trimmed) throw new Error(error)
  return trimmed
}
