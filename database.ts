import Dexie, { type EntityTable } from 'dexie'
import { z } from 'zod'
import { columns, date, field, operationTime, shiftType, value } from './domain'

const id = z.string().trim().min(1)
const instant = z.iso.datetime()
export const schemas = {
  employees: z.strictObject({ id, name: id }),
  shifts: z.strictObject({ id, day: date, type: shiftType, start: operationTime, end: operationTime }),
  shift_members: z.strictObject({ id, shiftId: id, employeeId: id, order: z.int().nonnegative() }),
  journals: z.strictObject({
    id, shiftId: id, responsibleId: id, status: z.enum(['ready', 'active', 'closed']),
    createdAt: instant, updatedAt: instant,
  }),
  journal_entries: z.strictObject({
    id, journalId: id, at: operationTime, kind: z.enum(['hourly', 'extra']),
    values: z.strictObject(Object.fromEntries(columns.map(column => [column.key, value])) as Record<z.infer<typeof field>, typeof value>),
    missingReason: z.strictObject({ text: id, authorId: id, at: instant }).optional(),
  }),
  shift_notes: z.strictObject({ id, journalId: id, text: id, authorId: id, at: instant }),
  shift_handovers: z.strictObject({ id, journalId: id, kind: z.enum(['accept', 'close']), text: id, authorId: id, at: instant }),
  missing_data_reasons: z.strictObject({ id, journalId: id, text: id }),
  audit_logs: z.strictObject({
    id, journalId: id, entryId: id, field, before: value, after: value, at: instant, authorId: id, reason: id,
  }),
  settings: z.strictObject({ id: z.literal('app'), theme: z.enum(['system', 'light', 'dark']), profileId: id.nullable() }),
}

export type Data = { [K in keyof typeof schemas]: z.infer<typeof schemas[K]>[] }
export type Journal = Data['journals'][number]
export type Entry = Data['journal_entries'][number]
export type Audit = Data['audit_logs'][number]
export type Settings = Data['settings'][number]
export const defaultSettings: Settings = { id: 'app', theme: 'system', profileId: null }
export const tableNames = Object.keys(schemas) as (keyof Data)[]

export class JournalDatabase extends Dexie {
  employees!: EntityTable<Data['employees'][number], 'id'>
  shifts!: EntityTable<Data['shifts'][number], 'id'>
  shift_members!: EntityTable<Data['shift_members'][number], 'id'>
  journals!: EntityTable<Journal, 'id'>
  journal_entries!: EntityTable<Entry, 'id'>
  shift_notes!: EntityTable<Data['shift_notes'][number], 'id'>
  shift_handovers!: EntityTable<Data['shift_handovers'][number], 'id'>
  missing_data_reasons!: EntityTable<Data['missing_data_reasons'][number], 'id'>
  audit_logs!: EntityTable<Audit, 'id'>
  settings!: EntityTable<Settings, 'id'>

  constructor(name = 'dstech-amm-v1') {
    super(name)
    this.version(1).stores({
      employees: 'id',
      shifts: 'id,&[day+type]',
      shift_members: 'id,shiftId,&[shiftId+employeeId]',
      journals: 'id,&shiftId,status',
      journal_entries: 'id,journalId,&[journalId+at]',
      shift_notes: 'id,journalId',
      shift_handovers: 'id,journalId,&[journalId+kind]',
      missing_data_reasons: 'id,&journalId',
      audit_logs: 'id,journalId,entryId',
      settings: 'id',
    })
  }
}
