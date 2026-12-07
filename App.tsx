import { useEffect, useState, type ChangeEvent } from 'react'
import {
  Archive, ArrowRight, CalendarDays, ChevronDown, Clock3, Download,
  Plus, RotateCcw, Upload, UserRound, X,
} from 'lucide-react'
import { liveQuery } from 'dexie'
import { almaty, displayDate, previousShift, shiftAt, shiftLabels, shiftPeriod, shortDate, weekday } from './domain'
import { defaultSettings, type Data, type Settings } from './database'
import { initialize, backupText, parseBackup, resetDemo, restore } from './backup'
import { journalView, journals, readData, type JournalView } from './journals'
import { ActionForm, errorText, Modal, Notice, PreviousShift, ShiftFacts, Status } from './ui'
import { JournalPage } from './JournalPage'
import { download } from './export'

const routes = [
  { id: 'home', title: 'Главная', short: 'Главная', icon: '▦' },
  { id: 'journal', title: 'Электронный журнал', short: 'Журнал', icon: '◈' },
  { id: 'archive', title: 'Архив журналов', short: 'Архив', icon: '▤' },
  { id: 'data', title: 'Управление данными', short: 'Данные', icon: '≋' },
  { id: 'settings', title: 'Настройки', short: 'Настройки', icon: '⚙' },
] as const

function CreateJournal({ current, data, close }: { current: string; data: Data; close: () => void }) {
  const shift = shiftAt(current)
  const [day, setDay] = useState(shift.day)
  const [type, setType] = useState(shift.type)
  const [crew, setCrew] = useState([{ key: 0, name: '' }])
  const [counter, setCounter] = useState(1)
  const [responsible, setResponsible] = useState(0)
  const duplicate = data.shifts.some(row => row.day === day && row.type === type)
  return <Modal title="Создать журнал" close={close}>
    <ActionForm label="Создать журнал" close={close}
      disabled={duplicate || !day || crew.some(member => !member.name.trim())}
      act={async () => {
        const id = await journals.create(day, type, crew.map(member => member.name), crew.findIndex(member => member.key === responsible))
        location.hash = '#/journal/' + id
      }}>
      <div className="form-columns"><label>Дата начала смены<input type="date" required value={day} onChange={e => setDay(e.target.value)}/></label>
        <label>Тип смены<select value={type} onChange={e => setType(e.target.value === 'night' ? 'night' : 'day')}>
          <option value="day">Дневная · 08:00–20:00</option><option value="night">Ночная · 20:00–08:00</option>
        </select></label></div>
      {duplicate && <p className="alert">На эту дату и тип смены журнал уже создан.</p>}
      <fieldset><legend>Состав бригады</legend>
        {crew.map((member, index) => <div className="crew-row" key={member.key}>
          <input aria-label={'ФИО сотрудника ' + (index + 1)} placeholder="Фамилия Имя Отчество" list="known-employees" value={member.name} required
            onChange={event => setCrew(list => list.map(item => item.key === member.key ? { ...item, name: event.target.value } : item))}/>
          <button className="icon-button" type="button" disabled={crew.length === 1} aria-label={'Убрать сотрудника ' + (index + 1)} onClick={() => {
            const remaining = crew.filter(item => item.key !== member.key)
            setCrew(remaining)
            if (responsible === member.key) setResponsible(remaining[0].key)
          }}><X size={17}/></button>
        </div>)}
        <datalist id="known-employees">{data.employees.map(person => <option value={person.name} key={person.id}/>)}</datalist>
        <button className="button" type="button" onClick={() => { setCrew([...crew, { key: counter, name: '' }]); setCounter(counter + 1) }}><Plus size={17}/> Добавить сотрудника</button>
      </fieldset>
      <label>Ответственный<select aria-label="Ответственный" value={responsible} onChange={event => setResponsible(Number(event.target.value))}>
        {crew.map((member, i) => <option value={member.key} key={member.key}>{member.name.trim() || 'Сотрудник ' + (i + 1)}</option>)}
      </select></label>
    </ActionForm>
  </Modal>
}

function Home({ current, view, prior, create, profile }: { current: string; view?: JournalView; prior?: JournalView; create: () => void; profile: string | null }) {
  const shift = shiftAt(current)
  const day = current.slice(0, 10)
  const path = '#/journal/' + view?.journal.id
  const responsible = profile === view?.journal.responsibleId
  return <>
    <div className="page-heading home-heading"><div><h1>Главная</h1><p>Сменный журнал руднотермической печи</p></div>
      <div className="actions"><button className="button primary" onClick={create}><Plus size={18}/> Создать журнал</button></div>
    </div>
    <div className="calendar-strip">
      <div className="calendar-date"><div className="date-icon"><CalendarDays size={22}/></div><div><strong>{displayDate(day)}</strong><div className="muted capitalize">{weekday(day)}</div></div></div>
      <div className="calendar-clock"><Clock3 size={19}/><div><time>{current.slice(11, 19)}</time><small>Asia/Almaty</small></div></div>
    </div>
    <div className="home-grid">
      <section className="panel current-panel">
        <div className="section-heading"><h2>Текущая смена</h2>{view ? <Status status={view.journal.status}/> : <span className="status ready"><span/> Журнал не создан</span>}</div>
        <div className="shift-banner"><div className="shift-icon"><Clock3 size={23}/></div><div><h3>{shiftLabels[shift.type]} смена</h3><p>{shiftPeriod(shift)}</p></div></div>
        {view ? <>
          <dl className="crew-facts"><div><dt>Ответственный сотрудник</dt><dd>{view.responsible}</dd></div>
            <div><dt>Состав бригады</dt><dd><ul>{view.members.map(member => <li key={member.id}>{view.name(member.employeeId)}</li>)}</ul></dd></div></dl>
          <div className="card-actions actions">
            <a className="button primary" href={path + (view.journal.status === 'ready' && responsible ? '/accept' : '')}>
              {view.journal.status === 'ready' && responsible ? 'Принять смену' : view.journal.status === 'active' && responsible ? 'Продолжить заполнение' : 'Открыть журнал'} <ArrowRight size={17}/></a>
            {view.journal.status === 'active' && responsible && <a className="button" href={path + '/close'}>Передать смену</a>}
          </div>
        </> : <div className="empty"><p>Создайте журнал для текущей смены и укажите состав бригады.</p></div>}
      </section>
      <section className="panel prior-panel">
        <div className="section-heading"><h2>Предыдущая смена</h2><Archive size={20} className="muted"/></div>
        <PreviousShift view={prior} link/>
        <div className="card-actions"><a className="button" href="#/archive">Открыть архив <ArrowRight size={17}/></a></div>
      </section>
    </div>
  </>
}

function ArchivePage({ data }: { data: Data }) {
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [type, setType] = useState('')
  const [exact, setExact] = useState('')
  const needle = query.trim().toLocaleLowerCase('ru')
  const records = data.journals.filter(journal => journal.status === 'closed').map(journal => journalView(data, journal))
    .filter(view => (!type || view.shift.type === type) && (!exact || exact === view.shift.day)
      && (!from || view.shift.day >= from) && (!to || view.shift.day <= to)
      && (!needle || view.members.some(member => view.name(member.employeeId).toLocaleLowerCase('ru').includes(needle))))
    .sort((a, b) => b.shift.start.localeCompare(a.shift.start))
  return <>
    <div className="page-heading"><div><h1>Архив журналов</h1><p>Завершённые рабочие смены</p></div></div>
    <section className="panel">
      <div className="filters">
        <label>Поиск по ФИО<input type="search" placeholder="Фамилия или имя" value={query} onChange={e => setQuery(e.target.value)}/></label>
        <label>Дата смены<input type="date" value={exact} onChange={e => setExact(e.target.value)}/></label>
        <label>Период с<input type="date" value={from} max={to || undefined} onChange={e => setFrom(e.target.value)}/></label>
        <label>Период по<input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)}/></label>
        <label>Тип смены<select value={type} onChange={e => setType(e.target.value)}><option value="">Все смены</option><option value="day">Дневная</option><option value="night">Ночная</option></select></label>
      </div>
      {records.length ? <div className="table-scroll archive-scroll"><table className="archive-table">
        <thead><tr><th>Дата</th><th>Смена</th><th>Состав бригады</th><th>Ответственный</th><th>Статус</th><th><span className="sr-only">Открыть</span></th></tr></thead>
        <tbody>{records.map(view => <tr key={view.journal.id}>
          <td><strong>{shortDate(view.shift.day)}</strong><small>{weekday(view.shift.day)}</small></td>
          <td><strong>{shiftLabels[view.shift.type]}</strong><small>{shiftPeriod(view.shift)}</small></td>
          <td>{view.members.map(member => <div key={member.id}>{view.name(member.employeeId)}</div>)}</td>
          <td>{view.responsible}</td><td><Status status="closed"/></td>
          <td><a className="icon-button" aria-label={'Открыть журнал ' + shortDate(view.shift.day) + ' ' + shiftLabels[view.shift.type]} href={'#/journal/' + view.journal.id}><ArrowRight size={19}/></a></td>
        </tr>)}</tbody>
      </table></div> : <div className="empty">По выбранным условиям журналы не найдены.</div>}
    </section>
  </>
}

function DataPage() {
  const [modal, setModal] = useState<'restore' | 'demo'>()
  const [candidate, setCandidate] = useState('')
  const [filename, setFilename] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [checking, setChecking] = useState(false)
  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setMessage('')
    setChecking(true)
    try {
      const text = await file.text()
      parseBackup(text)
      setCandidate(text)
      setFilename(file.name)
      setModal('restore')
    } catch (failure) { setError(errorText(failure)) } finally { setChecking(false) }
  }
  async function saveBackup() {
    setError('')
    try {
      download('dstech-amm-backup-' + almaty().slice(0, 10) + '.json', await backupText(), 'application/json')
      setMessage('Резервная копия сформирована.')
    } catch (failure) { setError(errorText(failure)) }
  }
  const close = () => { setModal(undefined); setCandidate('') }
  return <>
    <div className="page-heading"><div><h1>Управление данными</h1><p>Резервное копирование и демонстрационные журналы</p></div></div>
    <div className="alert">Журналы хранятся в этом браузере. Очистка данных сайта может привести к их потере. У каждого устройства своя база.</div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {message && <Notice>{message}</Notice>}
    <section className="panel data-actions">
      <div><div><h2>Резервная копия</h2><p className="muted">Скачайте полную копию журналов и настроек в формате JSON.</p></div>
        <button className="button primary" onClick={() => void saveBackup()}><Download size={17}/> Скачать JSON</button></div>
      <div><div><h2>Восстановление</h2><p className="muted">Загрузите ранее сохранённую резервную копию.</p></div>
        <label className="button file-button"><Upload size={17}/>{checking ? 'Проверка…' : 'Выбрать JSON'}
          <input type="file" accept=".json,application/json" onChange={choose} disabled={checking}/></label></div>
      <div><div><h2>Демонстрационные данные</h2><p className="muted">Восстановите исходный набор с вымышленными журналами.</p></div>
        <button className="button" onClick={() => setModal('demo')} disabled={checking}><RotateCcw size={17}/> Сбросить демо</button></div>
    </section>
    {modal === 'restore' && <Modal title="Восстановить резервную копию?" close={close}>
      <ActionForm label="Заменить и восстановить" close={close} danger act={async () => { await restore(candidate); setMessage('Резервная копия восстановлена.') }}>
        <div className="alert">Файл «{filename}» полностью заменит текущие журналы, профили, историю исправлений и настройки.</div>
      </ActionForm>
    </Modal>}
    {modal === 'demo' && <Modal title="Сбросить демонстрационные данные?" close={close}>
      <ActionForm label="Заменить данные" close={close} danger act={async () => { await resetDemo(); setMessage('Демонстрационные журналы восстановлены.') }}>
        <div className="alert">Текущая локальная база будет заменена демонстрационными данными. Скачайте резервную копию, если хотите сохранить изменения.</div>
      </ActionForm>
    </Modal>}
  </>
}

function SettingsPage({ settings }: { settings: Settings }) {
  return <>
    <div className="page-heading"><div><h1>Настройки</h1><p>Оформление и локальные профили</p></div></div>
    <section className="panel data-actions">
      <div><div><h2>Тема оформления</h2><p className="muted">Выберите режим отображения интерфейса.</p></div>
        <select aria-label="Тема оформления" value={settings.theme} onChange={e => void journals.updateSettings({ theme: e.target.value as Settings['theme'] })}>
          <option value="system">Как в системе</option><option value="light">Светлая</option><option value="dark">Тёмная</option>
        </select></div>
      <div><div><h2>Локальный профиль</h2><p className="muted">Профиль подписывает действия в демонстрационной базе. Любой пользователь этого браузера может его переключить.</p></div></div>
      <div><div><h2>Часовой пояс</h2><p className="muted">Время смен и событий отображается в часовом поясе Asia/Almaty.</p></div></div>
    </section>
  </>
}

function CassetteMark() {
  return <img className="brandmark" src={import.meta.env.BASE_URL + 'cassette.svg'} alt=""/>
}

export function App() {
  const [path, setPath] = useState(location.hash)
  const [current, setCurrent] = useState(() => almaty())
  const [data, setData] = useState<Data>()
  const [error, setError] = useState('')
  const [profileError, setProfileError] = useState('')
  const [create, setCreate] = useState(false)
  const [update, setUpdate] = useState<ServiceWorker>()
  useEffect(() => {
    function handleHash() { setPath(location.hash); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', handleHash)
    const timer = window.setInterval(() => setCurrent(almaty()), 1000)
    let subscription: { unsubscribe(): void } | undefined
    let disposed = false
    initialize().then(() => {
      if (!disposed) subscription = liveQuery(() => readData()).subscribe({ next: setData, error: failure => setError(errorText(failure)) })
    }).catch(failure => setError(errorText(failure)))
    return () => {
      disposed = true
      subscription?.unsubscribe()
      window.removeEventListener('hashchange', handleHash)
      window.clearInterval(timer)
    }
  }, [])
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    const base = import.meta.env.BASE_URL
    navigator.serviceWorker.register(base + 'sw.js', { scope: base }).then(registration => {
      const showUpdate = () => { if (registration.waiting && navigator.serviceWorker.controller) setUpdate(registration.waiting) }
      showUpdate()
      registration.addEventListener('updatefound', () => registration.installing?.addEventListener('statechange', showUpdate))
    }).catch(failure => console.warn('Не удалось включить офлайн-режим', failure))
  }, [])
  const parts = path.replace(/^#\/?/, '').split('/')
  const route = routes.find(item => item.id === parts[0])?.id ?? 'home'
  const settings = data?.settings[0] ?? defaultSettings
  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
    const themeColor = document.querySelector('meta[name="theme-color"]')
    const updateThemeColor = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && systemTheme.matches)
      themeColor?.setAttribute('content', dark ? '#000000' : '#f7f8fa')
    }
    updateThemeColor()
    systemTheme.addEventListener('change', updateThemeColor)
    return () => systemTheme.removeEventListener('change', updateThemeColor)
  }, [settings.theme])
  const currentShift = shiftAt(current)
  function viewForShift(id: string) {
    const journal = data?.journals.find(row => row.shiftId === id)
    return data && journal ? journalView(data, journal) : undefined
  }
  const currentView = viewForShift(currentShift.id)
  const prior = viewForShift(previousShift(currentShift).id)
  const chosen = parts[1] ? data?.journals.find(journal => journal.id === parts[1]) : currentView?.journal
  const view = data && chosen ? journalView(data, chosen) : undefined
  const action = parts[2] === 'accept' || parts[2] === 'close' ? parts[2] : undefined
  const navRoute = route === 'journal' && view?.journal.status === 'closed' ? 'archive' : route
  return <div className="shell">
    <a href="#main" className="skip-link" onClick={event => { event.preventDefault(); document.getElementById('main')?.focus() }}>Перейти к содержимому</a>
    <aside className="sidebar">
      <a className="brand" href="#/home"><CassetteMark/><div><strong>DSTech</strong><span>Project A.M.M.</span></div></a>
      <nav aria-label="Основная навигация">{routes.map(({ id, title, icon }) => <a key={id} href={'#/' + id} className={id === navRoute ? 'selected' : ''} aria-current={id === navRoute ? 'page' : undefined}>
        <span className="nav-icon" aria-hidden="true">{icon}</span>{title}</a>)}</nav>
      <div className="sidebar-foot"><span className="demo-dot"/> v0.1 Demo</div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="top-context">
          <a className="mobile-brand" href="#/home" aria-label="DSTech — главная"><CassetteMark/></a>
          <span className="top-title">DSTech <span>/ {routes.find(item => item.id === navRoute)?.title}</span></span>
        </div>
        <div className="top-actions">
          {update && <button className="button" onClick={() => {
            navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true })
            update.postMessage('activate')
          }}>Обновить приложение</button>}
          {data && <label className="profile"><UserRound size={17}/><select aria-label="Локальный профиль" value={settings.profileId ?? ''} onChange={event => {
            setProfileError('')
            void journals.updateSettings({ profileId: event.target.value || null }).catch(failure => setProfileError(errorText(failure)))
          }}>
            <option value="">Выбрать профиль</option>{data.employees.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select><ChevronDown size={15}/></label>}
        </div>
      </header>
      <nav className="mobile-nav" aria-label="Основная навигация">{routes.map(({ id, short, icon }) => <a key={id} href={'#/' + id} className={id === navRoute ? 'selected' : ''} aria-current={id === navRoute ? 'page' : undefined}>
        <span className="nav-icon" aria-hidden="true">{icon}</span>{short}</a>)}</nav>
      <main id="main" tabIndex={-1} className="main">
        {(error || profileError) && <div className="alert error" role="alert">{error || profileError}</div>}
        {!data && !error && <p role="status">Открываем локальный журнал…</p>}
        {data && route === 'home' && <Home current={current} view={currentView} prior={prior} create={() => setCreate(true)} profile={settings.profileId}/>}
        {data && route === 'journal' && (view
          ? <>{(!parts[1] || view.journal.status !== 'closed') && data.journals.some(journal => journal.status !== 'closed' && journal.id !== view.journal.id) &&
            <label className="journal-picker">Открытые журналы<select aria-label="Открытые журналы" value={view.journal.id} onChange={event => { location.hash = '#/journal/' + event.target.value }}>
              {data.journals.filter(journal => journal.status !== 'closed' || journal.id === view.journal.id).map(journal => {
                const shift = data.shifts.find(item => item.id === journal.shiftId)!
                return <option key={journal.id} value={journal.id}>{shortDate(shift.day)} · {shiftLabels[shift.type]}</option>
              })}
            </select></label>}
            <JournalPage key={view.journal.id + (action ?? '')} view={view} prior={viewForShift(previousShift(view.shift).id)} profile={settings.profileId} current={current} action={action}/></>
          : <><div className="page-heading"><div><h1>Электронный журнал</h1><p>{parts[1] ? 'Запрошенный журнал не найден.' : 'Для текущей смены журнал ещё не создан.'}</p></div>
            {!parts[1] && <button className="button primary" onClick={() => setCreate(true)}><Plus size={18}/> Создать журнал</button>}</div>
            {!parts[1] && data.journals.some(journal => journal.status !== 'closed') && <section className="panel">
              <h2>Открытые журналы</h2><div className="open-list">{data.journals.filter(journal => journal.status !== 'closed').map(journal => {
                const openView = journalView(data, journal)
                return <div key={journal.id}><ShiftFacts view={openView}/><a className="button" href={'#/journal/' + journal.id}>Открыть <ArrowRight size={17}/></a></div>
              })}</div>
            </section>}</>)}
        {data && route === 'archive' && <ArchivePage data={data}/>}
        {data && route === 'data' && <DataPage/>}
        {data && route === 'settings' && <SettingsPage settings={settings}/>}
      </main>
    </div>
    {data && create && <CreateJournal current={current} data={data} close={() => setCreate(false)}/>}
  </div>
}
