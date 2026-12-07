import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Check, X } from 'lucide-react'
import { displayDate, shiftLabels, shiftPeriod, stamp, statusLabels, weekday } from './domain'
import type { Journal } from './database'
import type { JournalView } from './journals'

export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export function Modal({ title, close, children, wide = false }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => { dialog.close() }
  }, [])
  return createPortal(<dialog ref={ref} className={wide ? 'modal wide' : 'modal'} aria-labelledby="modal-title"
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="modal-head"><h2 id="modal-title">{title}</h2><button className="icon-button" onClick={close} aria-label="Закрыть"><X size={20}/></button></div>
    <div className="modal-body">{children}</div>
  </dialog>, document.body)
}

export function ActionForm({ act, close, label, children, disabled, danger }: {
  act: () => Promise<void>; close: () => void; label: string; children: ReactNode; disabled?: boolean; danger?: boolean
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try { await act(); close() } catch (failure) { setError(errorText(failure)) } finally { setBusy(false) }
  }
  return <form onSubmit={submit} className="form-stack">
    {children}
    {error && <p role="alert" className="alert error">{error}</p>}
    <footer className="modal-actions">
      <button type="button" className="button" onClick={close} disabled={busy}>Отмена</button>
      <button className={'button ' + (danger ? 'danger' : 'primary')} disabled={busy || disabled}>{busy ? 'Сохранение…' : label}</button>
    </footer>
  </form>
}

export function Status({ status }: { status: Journal['status'] }) {
  return <span className={'status ' + status}><span/>{statusLabels[status]}</span>
}

export function ShiftFacts({ view }: { view: JournalView }) {
  return <dl className="facts">
    <div><dt>Дата смены</dt><dd>{displayDate(view.shift.day)}, {weekday(view.shift.day)}</dd></div>
    <div><dt>Рабочая смена</dt><dd>{shiftLabels[view.shift.type]} · {shiftPeriod(view.shift)}</dd></div>
    <div><dt>Ответственный</dt><dd>{view.responsible}</dd></div>
    <div><dt>Бригада</dt><dd>{view.members.map(member => view.name(member.employeeId)).join(', ')}</dd></div>
  </dl>
}

export function PreviousShift({ view, link = false }: { view?: JournalView; link?: boolean }) {
  if (!view) return <p className="muted">Журнал предыдущей смены отсутствует.</p>
  return <div className="previous">
    <div className="section-heading">
      <div><strong>{shiftLabels[view.shift.type]} · {displayDate(view.shift.day)}</strong><div className="muted">{shiftPeriod(view.shift)}</div></div>
      {link && <a className="icon-button" href={'#/journal/' + view.journal.id} aria-label="Открыть предыдущий журнал"><ArrowUpRight size={19}/></a>}
    </div>
    <dl className="facts">
      <div><dt>Ответственный</dt><dd>{view.responsible}</dd></div>
      <div><dt>Бригада</dt><dd>{view.members.map(member => view.name(member.employeeId)).join(', ')}</dd></div>
    </dl>
    <div className="note-block"><strong>Итоговое примечание</strong><p>{view.outgoing?.text ?? 'Предыдущая смена ещё не сдана.'}</p>
      {view.outgoing && <small className="muted">Сдана {stamp(view.outgoing.at)}</small>}</div>
    {view.reason && <div className="alert"><strong>Причина отсутствия данных</strong><p className="multiline">{view.reason}</p></div>}
  </div>
}

export function Notice({ children }: { children: ReactNode }) {
  return <div className="notice" role="status"><Check size={18}/>{children}</div>
}
