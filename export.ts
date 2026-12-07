import { strToU8, zipSync } from 'fflate'
import { columns, shiftLabels, shiftPeriod, shortDate, stamp, statusLabels, time, weekday, type Value } from './domain'
import type { JournalView } from './journals'

export function download(name: string, data: BlobPart, mime: string) {
  const url = URL.createObjectURL(new Blob([data], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 5_000)
}

const esc = (text: string) => Array.from(text).filter(char => {
  const cp = char.codePointAt(0)!
  return cp === 9 || cp === 10 || cp === 13 || (cp >= 32 && cp <= 0xd7ff)
    || (cp >= 0xe000 && cp <= 0xfffd) || cp >= 0x10000
}).join('').replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]!)
const xml = (body: string) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const relationshipFile = (body: string) => xml('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + body + '</Relationships>')

export function makeWorkbook(view: JournalView) {
  const { shift, journal, entries, notes, incoming, outgoing, reason, nextAcceptance, name } = view
  const rows: Value[][] = [
    ['ЖУРНАЛ РАБОТЫ РУДНОТЕРМИЧЕСКОЙ ПЕЧИ'],
    ['Дата', shortDate(shift.start), weekday(shift.day)],
    ['Смена', shiftLabels[shift.type], shiftPeriod(shift)],
    ['Бригада', view.members.map(member => name(member.employeeId)).join(', ')],
    ['Ответственный', view.responsible],
    ['Статус', statusLabels[journal.status]],
    [],
  ]
  const firstHeader = rows.length + 1
  const secondHeader = firstHeader + 1
  rows.push(['Время', columns[0].label, columns[1].label, 'Шихта', null, null, null, 'Отметка до', 'Отметка после'])
  rows.push([null, null, null, ...columns.slice(2, 6).map(column => column.label)])
  function appendEntries(items: JournalView['entries']) {
    for (const entry of items) {
      const clock = shift.type === 'night' ? shortDate(entry.at) + ' ' + time(entry.at) : time(entry.at)
      rows.push([clock, ...columns.map(column => entry.values[column.key])])
    }
  }
  appendEntries(entries)
  if (view.legacyEntries.length) {
    rows.push([], ['Записи по прежнему расписанию'])
    appendEntries(view.legacyEntries)
  }
  const notesStart = rows.length + 2
  rows.push([], ['Примечание при приёме', incoming?.text ?? null])
  if (incoming) rows.push(['Смену принял', name(incoming.authorId), stamp(incoming.at)])
  for (const note of notes) rows.push(['Примечание в течение смены', note.text, name(note.authorId), stamp(note.at)])
  for (const item of view.intervalReasons) {
    rows.push(['Пропуск ' + item.period, item.text + '\n' + name(item.authorId) + ' · ' + stamp(item.at)])
  }
  rows.push(['Итоговое примечание', outgoing?.text ?? null], ['Причина отсутствия данных', reason ?? null])
  if (outgoing) rows.push(['Смену сдал', name(outgoing.authorId), stamp(outgoing.at)])
  if (nextAcceptance) rows.push(['Следующую смену принял', name(nextAcceptance.authorId), stamp(nextAcceptance.at)])
  const merges = [
    'A1:I1', 'B4:I4', 'B5:I5',
    ...['A', 'B', 'C', 'H', 'I'].map(col => col + firstHeader + ':' + col + secondHeader),
    'D' + firstHeader + ':G' + firstHeader,
  ]
  for (let i = notesStart; i <= rows.length; i++) {
    if (rows[i - 1].length === 2) merges.push('B' + i + ':I' + i)
  }
  const sheetRows = rows.map((cells, i) => {
    const n = i + 1
    const header = n === firstHeader || n === secondHeader || n === 1
    const style = header ? ' s="1"' : n >= notesStart || n === 4 ? ' s="2"' : ''
    const contents = cells.map((cell, j) => {
      const ref = String.fromCharCode(65 + j) + n
      if (typeof cell === 'number') return '<c r="' + ref + '"' + style + '><v>' + cell + '</v></c>'
      if (cell === null) return header ? '<c r="' + ref + '"' + style + '/>' : ''
      return '<c r="' + ref + '" t="inlineStr"' + style + '><is><t xml:space="preserve">' + esc(cell) + '</t></is></c>'
    }).join('')
    const height = n >= notesStart || n === 4
      ? ' ht="' + Math.min(390, Math.max(24, 15 * String(cells[1] ?? '').split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 90)), 0))) + '" customHeight="1"'
      : ''
    return '<row r="' + n + '"' + height + '>' + contents + '</row>'
  }).join('')
  const files = {
    '[Content_Types].xml': xml('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    '_rels/.rels': relationshipFile('<Relationship Id="rId1" Type="' + relations + '/officeDocument" Target="xl/workbook.xml"/>'),
    'xl/workbook.xml': xml('<workbook xmlns="' + spreadsheet + '" xmlns:r="' + relations + '"><sheets><sheet name="Журнал" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': relationshipFile('<Relationship Id="rId1" Type="' + relations + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + relations + '/styles" Target="styles.xml"/>'),
    'xl/styles.xml': xml('<styleSheet xmlns="' + spreadsheet + '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'),
    'xl/worksheets/sheet1.xml': xml('<worksheet xmlns="' + spreadsheet + '"><cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="7" width="17" customWidth="1"/><col min="8" max="9" width="20" customWidth="1"/></cols><sheetData>' + sheetRows + '</sheetData><mergeCells count="' + merges.length + '">' + merges.map(ref => '<mergeCell ref="' + ref + '"/>').join('') + '</mergeCells></worksheet>'),
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, body]) => [name, strToU8(body)])))
}

export function exportWorkbook(view: JournalView) {
  const bytes = makeWorkbook(view)
  download('DSTech-AMM-' + view.shift.id + '.xlsx', new Uint8Array(bytes).buffer, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}
