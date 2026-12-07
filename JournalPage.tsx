import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, CircleAlert, ClipboardCheck, Download, History, Plus, Printer, Trash2 } from 'lucide-react'
import {
  columns, displayValue, missingIn, parseValue, recordingDeadline, recordingPeriod, shiftLabels, shortDate, stamp, time, type Field, type Value,
} from './domain'
import { journals, type JournalView } from './journals'
import type { Audit, Entry } from './database'
import { ActionForm, errorText, Modal, PreviousShift, ShiftFacts, Status } from './ui'
import { exportWorkbook } from './export'

function CellInput({ value, label, save, editState }: {
  value: Value; label: string; save: (next: Value, expected: Value) => Promise<void>;
  editState: (pending: number, error?: string) => void;
}) {
  const [draft, setDraft] = useState(displayValue(value))
  const [error, setError] = useState(false)
  const draftRef = useRef(draft)
  const committed = useRef(value)
  const dirty = useRef(false)
  const busy = useRef(false)
  const timeout = useRef<number | undefined>(undefined)
  const live = useRef({ save, editState })
  live.current = { save, editState }

  useEffect(() => {
    if (!dirty.current && !busy.current) {
      draftRef.current = displayValue(value)
      committed.current = value
      setDraft(draftRef.current)
    }
  }, [value])

  async function flush() {
    window.clearTimeout(timeout.current)
    if (!dirty.current || busy.current) return
    busy.current = true
    dirty.current = false
    const raw = draftRef.current
    const next = parseValue(raw)
    try {
      if (next !== committed.current) await live.current.save(next, committed.current)
      committed.current = next
      setError(false)
      live.current.editState(-1)
    } catch (failure) {
      setError(true)
      live.current.editState(-1, errorText(failure))
    } finally {
      busy.current = false
      if (dirty.current) void flush()
    }
  }
  useEffect(() => () => { void flush() }, [])

  function advance(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    const fields = Array.from(event.currentTarget.closest('table')!.querySelectorAll<HTMLInputElement>('input[data-cell]'))
    const next = fields[fields.indexOf(event.currentTarget) + (event.shiftKey ? -1 : 1)]
    if (next) next.focus()
    else event.currentTarget.blur()
  }
  return <input data-cell aria-label={label} aria-invalid={error || undefined} autoComplete="off"
    value={draft} placeholder="—" onFocus={event => event.currentTarget.select()} onKeyDown={advance}
    onBlur={() => { void flush() }}
    onChange={event => {
      draftRef.current = event.target.value
      setDraft(draftRef.current)
      if (!dirty.current) live.current.editState(1)
      dirty.current = true
      window.clearTimeout(timeout.current)
      timeout.current = window.setTimeout(() => { void flush() }, 450)
    }}/>
}

export function JournalTable({ view, render, extraAction, entryStatus, current }: {
  view: JournalView; render?: (entry: Entry, field: Field, label: string) => ReactNode;
  extraAction?: (entry: Entry) => ReactNode; entryStatus?: (entry: Entry) => ReactNode; current?: string;
}) {
  return <table className="journal-table">
    <thead>
      <tr><th rowSpan={2} scope="col">Время</th><th rowSpan={2} scope="col">{columns[0].label}</th><th rowSpan={2} scope="col">{columns[1].label}</th>
        <th colSpan={4} scope="colgroup" className="group">Шихта</th><th rowSpan={2} scope="col">Отметка до</th><th rowSpan={2} scope="col">Отметка после</th>
        {extraAction && <th rowSpan={2} scope="col" className="row-actions"><span className="sr-only">Действия</span></th>}</tr>
      <tr>{columns.slice(2, 6).map(column => <th key={column.key} scope="col">{column.label}</th>)}</tr>
    </thead>
    <tbody>{view.entries.map(entry => {
      const extra = entry.kind === 'extra'
      const deadline = recordingDeadline(view.shift, entry)
      const selected = current && deadline && entry.at <= current && current < deadline
      return <tr key={entry.id} className={(selected ? 'current-row ' : '') + (extra ? 'extra-row' : '')}>
        <th scope="row"><div className="time-cell">{time(entry.at)}{selected && <span title="Текущий интервал" className="current-dot"><span className="sr-only">Текущий интервал</span></span>}</div>
          {view.shift.type === 'night' && <small>{shortDate(entry.at)}</small>}
          {extra && <small className="extra-label">Доп. запись</small>}
          {entryStatus?.(entry)}</th>
        {columns.map(column => <td key={column.key} className={entry.values[column.key] === null ? 'missing' : ''}>
          {render ? render(entry, column.key, column.label) : displayValue(entry.values[column.key]) || '—'}</td>)}
        {extraAction && <td className="row-actions">{extra && extraAction(entry)}</td>}
      </tr>
    })}</tbody>
  </table>
}

function NoteSections({ view, printing = false }: { view: JournalView; printing?: boolean }) {
  const { incoming, outgoing, notes, reason, intervalReasons, name } = view
  return <div className="notes">
    <div className="note-block"><h3>Приём смены</h3>
      <p>{incoming ? incoming.text : 'Смена ещё не принята.'}</p>
      {incoming && <small className="muted">{name(incoming.authorId)} · {stamp(incoming.at)}</small>}
    </div>
    <div className="note-block"><h3>В течение смены</h3>
      {notes.length ? notes.map(note => <div key={note.id}><p>{note.text}</p><small className="muted">{name(note.authorId)} · {stamp(note.at)}</small></div>) : <p>Примечаний нет.</p>}
    </div>
    {(printing || outgoing) && <div className="note-block"><h3>Сдача смены</h3>
      <p>{outgoing?.text ?? 'Смена ещё не сдана.'}</p>
      {outgoing && <small className="muted">{name(outgoing.authorId)} · {stamp(outgoing.at)}</small>}
    </div>}
    {(printing || reason) && <div className="note-block"><h3>Причина отсутствия данных</h3><p>{reason ?? '—'}</p></div>}
    {!!intervalReasons.length && <div className="note-block"><h3>Причины пропуска интервалов</h3>
      {intervalReasons.map(item => <div key={item.entryId}><strong>{item.period}</strong>
        <p>{item.text}</p><small className="muted">{name(item.authorId)} · {stamp(item.at)}</small>
      </div>)}
    </div>}
  </div>
}

function PrintDocument({ view, generated }: { view: JournalView; generated: string }) {
  return <article className="print-document">
    <div className="print-title"><h1>ЖУРНАЛ РАБОТЫ РУДНОТЕРМИЧЕСКОЙ ПЕЧИ</h1>{!view.outgoing && <strong>Черновик</strong>}</div>
    <ShiftFacts view={view}/>
    <JournalTable view={view}/>
    {!!view.legacyEntries.length && <section>
      <h3>Записи по прежнему расписанию</h3>
      <JournalTable view={{ ...view, entries: view.legacyEntries }}/>
    </section>}
    <NoteSections view={view} printing/>
    <div className="signature-grid">
      <p>Смену сдал: {view.outgoing ? view.name(view.outgoing.authorId) + ' · ' + stamp(view.outgoing.at) : '____________________'}<br/>Подпись: ____________________</p>
      <p>Следующую смену принял: {view.nextAcceptance ? view.name(view.nextAcceptance.authorId) + ' · ' + stamp(view.nextAcceptance.at) : 'Смена ещё не принята'}<br/>Подпись: ____________________</p>
    </div>
    <p>Документ сформирован {stamp(generated)} (Asia/Almaty).</p>
  </article>
}

type Dialog =
  | { type: 'accept' | 'close' | 'note' | 'extra' | 'print' }
  | { type: 'delete'; entry: Entry }
  | { type: 'missed'; entry: Entry; period: string }
  | { type: 'correct'; entry: Entry; field: Field }
  | { type: 'history'; entry?: Entry; field?: Field }

export function JournalPage({ view, prior, profile, current, action }: { view: JournalView; prior?: JournalView; profile: string | null; current: string; action?: 'accept' | 'close' }) {
  const { journal } = view
  const id = journal.id
  const [dialog, setDialog] = useState<Dialog | undefined>(() => profile === journal.responsibleId
    && ((action === 'accept' && journal.status === 'ready') || (action === 'close' && journal.status === 'active'))
    ? { type: action } : undefined)
  const [text, setText] = useState('')
  const [reason, setReason] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [generated, setGenerated] = useState('')
  const [pending, setPending] = useState(0)
  const [saveError, setSaveError] = useState('')
  const active = journal.status === 'active'
  const closed = journal.status === 'closed'
  const responsible = profile === journal.responsibleId
  const onCrew = view.members.some(member => member.employeeId === profile)
  const hide = () => setDialog(undefined)
  function open(next: Dialog) {
    setText(next.type === 'correct' ? displayValue(next.entry.values[next.field]) : '')
    setReason('')
    setReviewed(false)
    if (next.type === 'print') setGenerated(new Date().toISOString())
    setDialog(next)
  }
  function editState(delta: number, error?: string) {
    setPending(count => count + delta)
    if (error) setSaveError(error)
  }
  useEffect(() => {
    if (!pending) return
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [pending])
  const missing = view.entries.map(entry => ({ entry, fields: missingIn(entry.values) })).filter(row => row.fields.length)
  const deadlines = new Map(view.entries.map(entry => [entry.id, recordingDeadline(view.shift, entry)]))
  const overdue = missing.filter(({ entry }) => {
    const end = deadlines.get(entry.id)
    return !entry.missingReason && end && current >= end
  })
  const unresolved = missing.filter(({ entry }) => !entry.missingReason)
  function selectedHistory(filter: Extract<Dialog, { type: 'history' }>) {
    return view.audit.filter(change => !filter.entry || (change.entryId === filter.entry.id && change.field === filter.field))
  }
  const textField = (label: string, placeholder?: string) => <label>{label}
    <textarea value={text} required onChange={event => setText(event.target.value)} placeholder={placeholder} rows={4}/></label>
  function historyRows(rows: Audit[]) {
    return rows.length ? <div className="history-list">{rows.map(change => {
      const row = (view.entries.find(entry => entry.id === change.entryId)
        ?? view.legacyEntries.find(entry => entry.id === change.entryId))!
      return <div className="note-block" key={change.id}>
        <strong>{shortDate(row.at)} · {time(row.at)} · {columns.find(column => column.key === change.field)?.label}</strong>
        <p><del>{displayValue(change.before) || 'Пусто'}</del> → <b>{displayValue(change.after) || 'Пусто'}</b></p>
        <p>{change.reason}</p><small className="muted">{view.name(change.authorId)} · {stamp(change.at)}</small>
      </div>
    })}</div> : <p className="muted">Исправлений пока нет.</p>
  }
  const addNotes = active && onCrew
  const canAddEntry = active && responsible
  function renderEntryStatus(entry: Entry) {
    const end = deadlines.get(entry.id)
    if (!end) return null
    const period = recordingPeriod(entry.at, end)
    if (current < entry.at) return <small>С {time(entry.at)}</small>
    if (current < end) return <small>До {time(end)}</small>
    if (entry.missingReason) return <small>Причина сохранена</small>
    if (responsible && missingIn(entry.values).length) {
      return <button className="text-button entry-reason" aria-label={'Указать причину за ' + period}
        onClick={() => open({ type: 'missed', entry, period })}>Указать причину</button>
    }
    return <small>Закрыт</small>
  }
  function renderCell(entry: Entry, field: Field, label: string) {
    const changes = view.audit.some(change => change.entryId === entry.id && change.field === field)
    const named = time(entry.at) + ' · ' + label
    const end = deadlines.get(entry.id)
    if (active && responsible && (!end || (entry.at <= current && current < end))) return <CellInput value={entry.values[field]} label={named} editState={editState}
      save={(next, expected) => journals.saveCell(id, entry.id, field, next, expected)}/>
    return <div className="read-cell">
      {closed && profile ? <button className="cell-button" aria-label={'Исправить ' + named} title={'Исправить ' + named}
        onClick={() => open({ type: 'correct', entry, field })}>{displayValue(entry.values[field]) || '—'}</button>
        : <span>{displayValue(entry.values[field]) || '—'}</span>}
      {changes && <button className="history-indicator" aria-label={'История ' + named} title={'История ' + named}
        onClick={() => open({ type: 'history', entry, field })}><History size={13}/></button>}
    </div>
  }
  return <>
    {closed && <a className="back-link" href="#/archive"><ArrowLeft size={17}/> Архив журналов</a>}
    <div className="page-heading"><div><h1>Электронный журнал</h1><p>{shiftLabels[view.shift.type]} смена · {shortDate(view.shift.day)}</p></div>
      <div className="actions">
        <button className="button" disabled={Boolean(pending)} onClick={() => open({ type: 'print' })}><Printer size={17}/> Печать / PDF</button>
        <button className="button" disabled={Boolean(pending)} onClick={() => exportWorkbook(view)}><Download size={17}/> Excel</button>
        {active && responsible && <button className="button primary" disabled={Boolean(pending)} onClick={() => open({ type: 'close' })}>Передать смену <ArrowRight size={17}/></button>}
        {journal.status === 'ready' && responsible && <button className="button primary" onClick={() => open({ type: 'accept' })}>Принять смену <ClipboardCheck size={17}/></button>}
      </div>
    </div>
    <section className="panel shift-summary">
      <div className="section-heading"><h2>Сведения о смене</h2><Status status={journal.status}/></div>
      <ShiftFacts view={view}/>
      {!closed && !responsible && <p className="alert">Для приёма, заполнения и сдачи выберите профиль ответственного сотрудника в верхней панели.</p>}
      {journal.status === 'ready' && responsible && <p className="alert">Примите смену, чтобы начать заполнение таблицы.</p>}
    </section>
    <section className="panel table-panel">
      <div className="section-heading table-toolbar"><div><h2>Технологические записи</h2>
        <div className="save-state muted" role="status">{pending ? 'Сохранение…' : saveError ? 'Ошибка сохранения' : 'Сохранено'} · {stamp(journal.updatedAt)}</div></div>
        <div className="actions">
          {canAddEntry && <button className="button" onClick={() => open({ type: 'extra' })}><Plus size={17}/> Добавить запись</button>}
          {closed && <button className="button" onClick={() => open({ type: 'history' })}><History size={17}/> История исправлений</button>}
        </div>
      </div>
      {saveError && <div className="alert error table-error" role="alert">{saveError} <button className="text-button" onClick={() => setSaveError('')}>Закрыть</button></div>}
      {active && responsible && !!overdue.length && <p className="alert table-error">Укажите причины за пропущенные интервалы перед сдачей смены.</p>}
      <div className="table-scroll" tabIndex={0} aria-label="Таблица технологических записей">
        <JournalTable view={view} current={closed ? undefined : current}
          extraAction={canAddEntry ? entry => <button className="icon-button delete" aria-label={'Удалить запись ' + time(entry.at)} onClick={() => open({ type: 'delete', entry })}><Trash2 size={16}/></button> : undefined}
          entryStatus={active ? renderEntryStatus : undefined}
          render={renderCell}/>
      </div>
    </section>
    {!!view.legacyEntries.length && <details className="panel">
      <summary>Записи по прежнему расписанию</summary>
      <div className="table-scroll" tabIndex={0} aria-label="Записи по прежнему расписанию">
        <JournalTable view={{ ...view, entries: view.legacyEntries }} render={renderCell}/>
      </div>
    </details>}
    <section className="panel">
      <div className="section-heading"><h2>Примечания</h2>{addNotes && <button className="button" onClick={() => open({ type: 'note' })}><Plus size={17}/> Добавить примечание</button>}</div>
      <NoteSections view={view}/>
    </section>
    {dialog?.type === 'accept' && <Modal title="Принять смену" close={hide}>
      <ActionForm label="Принять смену" close={hide} disabled={!text.trim() || (!!prior && !reviewed)} act={() => journals.accept(id, text, reviewed)}>
        <PreviousShift view={prior}/>
        {prior && <label className="check"><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)}/> С информацией предыдущей смены ознакомлен(а)</label>}
        {textField('Фактическое состояние печи')}
      </ActionForm>
    </Modal>}
    {dialog?.type === 'close' && <Modal title="Передать смену" close={hide}>
      <ActionForm label="Передать смену" close={hide}
        disabled={!text.trim() || !!overdue.length || (!!unresolved.length && !reason.trim())} act={() => journals.close(id, text, reason)}>
        <ShiftFacts view={view}/>
        <p>Заполненные записи: {view.entries.length - missing.length} из {view.entries.length}.</p>
        {!!unresolved.length && <div className="alert">
          <strong className="inline"><CircleAlert size={17}/>{overdue.length ? 'Укажите причины за закрытые интервалы в таблице' : 'Есть незаполненные показатели'}</strong>
          <ul className="missing-list">{unresolved.map(({ entry, fields }) => <li key={entry.id}>{shortDate(entry.at)} {time(entry.at)}: {fields.map(column => column.label).join(', ')}</li>)}</ul>
          <button type="button" className="text-button" onClick={hide}>Вернуться к заполнению</button>
        </div>}
        {textField('Итоговое примечание')}
        {!!unresolved.length && !overdue.length && <label>Причина отсутствия данных<textarea required value={reason} onChange={event => setReason(event.target.value)} rows={3}/></label>}
      </ActionForm>
    </Modal>}
    {dialog?.type === 'missed' && <Modal title={'Причина пропуска ' + dialog.period} close={hide}>
      <ActionForm label="Сохранить причину" close={hide} disabled={!text.trim()} act={() => journals.saveMissingReason(id, dialog.entry.id, text)}>
        <p>Не заполнено: {missingIn(dialog.entry.values).map(column => column.label).join(', ')}.</p>
        {textField('Почему данные за ' + dialog.period + ' не были заполнены?')}
      </ActionForm>
    </Modal>}
    {dialog?.type === 'extra' && <Modal title="Дополнительная запись" close={hide}>
      <ActionForm label="Добавить запись" close={hide} disabled={!text} act={() => journals.addEntry(id, text)}>
        <label>Время операции<input type="time" required value={text} onChange={event => setText(event.target.value)}/></label>
        {view.shift.type === 'night' && <p className="muted">Время с 00:00 до 07:59 относится к {shortDate(view.shift.end)}.</p>}
      </ActionForm>
    </Modal>}
    {dialog?.type === 'delete' && <Modal title="Удалить дополнительную запись?" close={hide}>
      <ActionForm label="Удалить запись" close={hide} danger act={() => journals.removeEntry(id, dialog.entry.id)}>
        <p>Запись за {shortDate(dialog.entry.at)} в {time(dialog.entry.at)} будет удалена вместе с её показателями.</p>
      </ActionForm>
    </Modal>}
    {dialog?.type === 'note' && <Modal title="Добавить примечание" close={hide}>
      <ActionForm label="Сохранить примечание" close={hide} disabled={!text.trim()} act={() => journals.addNote(id, text)}>{textField('Текст примечания')}</ActionForm>
    </Modal>}
    {dialog?.type === 'correct' && <Modal title="Исправить архивную запись" close={hide}>
      <ActionForm label="Сохранить исправление" close={hide} disabled={!reason.trim()} act={() => journals.correct(id, dialog.entry.id, dialog.field, parseValue(text), dialog.entry.values[dialog.field], reason)}>
        <p>{shortDate(dialog.entry.at)} · {time(dialog.entry.at)} · {columns.find(column => column.key === dialog.field)?.label}</p>
        <p className="muted">Текущее значение: {displayValue(dialog.entry.values[dialog.field]) || 'Пусто'}</p>
        <label>Новое значение<input value={text} onChange={event => setText(event.target.value)}/></label>
        <label>Причина исправления<textarea value={reason} required onChange={event => setReason(event.target.value)} rows={3}/></label>
      </ActionForm>
    </Modal>}
    {dialog?.type === 'history' && <Modal title="История исправлений" close={hide}>{historyRows(selectedHistory(dialog))}</Modal>}
    {dialog?.type === 'print' && <>
      <Modal title="Предварительный просмотр" close={hide} wide>
        <div className="print-controls"><p className="muted">A4 · альбомная ориентация</p><button className="button primary" onClick={() => window.print()}><Printer size={17}/> Печать / сохранить PDF</button></div>
        <PrintDocument view={view} generated={generated}/>
      </Modal>
      {createPortal(<div className="print-output"><PrintDocument view={view} generated={generated}/></div>, document.body)}
    </>}
  </>
}
