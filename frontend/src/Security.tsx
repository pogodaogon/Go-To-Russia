import { useEffect, useState } from 'react'
import { Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import './security.css'

export const roles:Record<string,string> = {
  admin:'Администратор', manager:'Руководитель', warehouse:'Кладовщик', sales:'Продажи', observer:'Наблюдатель',
}
const access:Record<string,string> = {
  admin:'Все операции, финансы, журнал, управление сотрудниками и резервными копиями.',
  manager:'Складские операции, контрагенты, финансы и журнал действий.',
  warehouse:'Каталог, адреса хранения, складские документы, резервы и пересчёт.',
  sales:'Контрагенты, заказы покупателей, резервы, отгрузки и возвраты от покупателей.',
  observer:'Просмотр каталога, остатков, контрагентов и документов.',
}
export type User = {id:number,username:string,full_name:string,active:boolean,role:string,finance:boolean,locked_until?:string}
type Session = {id:number,username:string,device:string,started:string,expires:string,current:boolean}
type Backup = {file:string,size:number,modified_at:string}
type Props = {user:User,token:string,device:string,exit:()=>void}
const dateLabel=(value:string)=>value?new Date(value.endsWith('Z')||value.includes('+')?value:value+'Z').toLocaleString('ru-RU'):'—'
const blank:User={id:0,username:'',full_name:'',role:'warehouse',active:true,finance:false}
const base='http://127.0.0.1:8000/api/'

export function Security({user,token,device,exit}:Props){
  const admin=user.role==='admin'
  const [tab,setTab]=useState('Профиль')
  const [users,setUsers]=useState<User[]>([])
  const [sessions,setSessions]=useState<Session[]>([])
  const [copies,setCopies]=useState<Backup[]>([])
  const [warning,setWarning]=useState('')
  const [editor,setEditor]=useState<User>()
  const [reset,setReset]=useState<User>()
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const [search,find]=useState('')
  const tabs=admin?['Профиль','Сотрудники','Сессии','Резервные копии']:['Профиль','Сессии']

  async function request(path:string,method='GET',body?:unknown){
    const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json',
      Authorization:'Bearer '+token,'X-Device-ID':device},body:body?JSON.stringify(body):undefined})
    if(res.status===401){exit();throw new Error('Войдите заново')}
    const data=await res.json()
    if(!res.ok)throw new Error(typeof data.detail==='string'?data.detail:'Проверьте длину логина и пароля.')
    return data
  }
  async function load(){
    await Promise.all([
      request('sessions').then(setSessions),
      ...(admin?[request('users').then(setUsers),request('backups').then(setCopies),
        request('backups/status').then(data=>setWarning(data.error))]:[]),
    ])
  }
  async function perform(task:()=>Promise<void>,message=''){
    setError('');setNotice('');setBusy(true)
    try{await task();setNotice(message)}
    catch(e){setError(e instanceof Error?e.message:'Ошибка соединения')}
    finally{setBusy(false)}
  }
  useEffect(()=>{void perform(load)},[token])
  function switchTab(t:string){
    setTab(t);setEditor(undefined);setReset(undefined);setError('');setNotice('')
  }
  async function save(form:FormData){
    if(!editor)return
    const account={role:editor.role,finance:editor.role==='sales'&&editor.finance,full_name:editor.full_name,active:editor.active}
    if(editor.id)await request('users/'+editor.id,'PATCH',account)
    else await request('users','POST',{...account,username:editor.username,password:form.get('password')})
    setEditor(undefined)
    await load()
  }
  function passwordForm(target?:User){
    return <form className="sec-form" key={target?.id||0} onSubmit={e=>{
      e.preventDefault()
      const fields=new FormData(e.currentTarget)
      void perform(async()=>{
        const new_password=fields.get('new_password')
        if(new_password!==fields.get('repeat'))throw new Error('Новые пароли не совпадают')
        if(target){
          await request('users/'+target.id+'/password','POST',{new_password})
          setReset(undefined)
          await load()
        }else{
          await request('auth/password','POST',{current_password:fields.get('current_password'),new_password})
          exit()
        }
      },'Пароль обновлён. Все сессии сотрудника завершены.')
    }}>
      <h2>{target?'Новый пароль для '+target.username:'Смена пароля'}</h2>
      <p>Минимум 12 символов. После смены пароля потребуется войти заново на всех устройствах.</p>
      {!target&&<label>Текущий пароль<input name="current_password" required type="password" autoComplete="current-password"/></label>}
      <label>Новый пароль<input name="new_password" required minLength={12} maxLength={128} type="password" autoComplete="new-password"/></label>
      <label>Повторите пароль<input name="repeat" required minLength={12} maxLength={128} type="password" autoComplete="new-password"/></label>
      <div className="sec-actions"><button className="primary">Сменить пароль</button>
        {target&&<button className="filter" type="button" onClick={()=>setReset(undefined)}>Отмена</button>}</div>
    </form>
  }
  const visible=users.filter(u=>(u.username+' '+u.full_name).toLowerCase().includes(search.toLowerCase().trim()))
  return <section className="security">
    <div className="welcome"><div><h1>Настройки и безопасность</h1>
      <p>{user.full_name||user.username} · {roles[user.role]}</p></div>
      <button className="filter" disabled={busy} onClick={()=>perform(load)}><RefreshCw size={14}/>Обновить</button>
    </div>
    <fieldset disabled={busy}>
      <nav>{tabs.map(t=><button key={t} aria-pressed={tab===t} onClick={()=>switchTab(t)}>{t}</button>)}</nav>
      {error&&<div className="sec-error" role="alert">{error}</div>}
      {notice&&<div className="sec-success" role="status">{notice}</div>}
      {tab==='Профиль'&&<div className="sec-columns">
        <section className="panel">{passwordForm()}</section>
        <section className="panel"><h2><ShieldCheck size={18}/>Мои права</h2>
          <p>{access[user.role]}</p><p>Финансовые данные · {user.finance?'доступны':'скрыты'}</p>
          <h2>Защита входа</h2><p>После пяти ошибок за 15 минут вход приостанавливается на 15 минут.</p>
          <button className="filter" onClick={()=>switchTab('Сессии')}>Открыть активные сессии</button>
        </section>
      </div>}
      {tab==='Сотрудники'&&admin&&<>
        {reset&&<section className="panel">{passwordForm(reset)}</section>}
        {editor&&<section className="panel">
          <form className="sec-form" key={editor.id} onSubmit={e=>{
            e.preventDefault()
            const fields=new FormData(e.currentTarget)
            void perform(()=>save(fields),editor.id?'Права и профиль сохранены':'Сотрудник добавлен')
          }}>
            <h2>{editor.id?'Профиль сотрудника':'Новый сотрудник'}</h2>
            <div className="sec-columns">
              <label>Имя и фамилия<input maxLength={120} value={editor.full_name} onChange={e=>setEditor({...editor,full_name:e.target.value})}/></label>
              <label>Логин<input required disabled={!!editor.id} minLength={3} maxLength={80} value={editor.username} onChange={e=>setEditor({...editor,username:e.target.value})}/></label>
              <label>Роль<select disabled={editor.id===user.id} value={editor.role}
                onChange={e=>setEditor({...editor,role:e.target.value,finance:false})}>
                {Object.entries(roles).map(([v,t])=><option key={v} value={v}>{t}</option>)}
              </select></label>
              {!editor.id&&<label>Пароль · от 12 символов<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required/></label>}
            </div>
            <p>{access[editor.role]}</p>
            {editor.role==='sales'&&<label className="sec-check"><input type="checkbox" checked={editor.finance}
              onChange={e=>setEditor({...editor,finance:e.target.checked})}/>Открыть цены, стоимость запасов и финансовые отчёты</label>}
            {editor.id>0&&editor.id!==user.id&&<p>Изменение прав завершит сессии сотрудника.</p>}
            <div className="sec-actions"><button className="primary">Сохранить</button>
              <button type="button" className="filter" onClick={()=>setEditor(undefined)}>Отмена</button></div>
          </form>
        </section>}
        {!editor&&!reset&&<section className="panel">
          <div className="sec-actions"><input type="search" value={search} placeholder="Поиск по имени или логину" onChange={e=>find(e.target.value)}/>
            <button className="primary" onClick={()=>setEditor(blank)}><Plus size={16}/>Добавить сотрудника</button></div>
          {visible.map(u=><article key={u.id}>
            <div><b>{u.full_name||u.username}{u.id===user.id?' · Вы':''}</b><small>{u.username} · {roles[u.role]}{u.role==='sales'&&u.finance?' · Финансы':''}</small></div>
            <span className={u.active&&!u.locked_until?'sec-on':'sec-off'}>{!u.active?'Заблокирован':u.locked_until?'Вход до '+dateLabel(u.locked_until)+' ограничен':'Активен'}</span>
            <div className="sec-actions">
              <button className="filter" onClick={()=>setEditor(u)}>Изменить</button>
              {u.id!==user.id&&<>
                <button className="filter" onClick={()=>setReset(u)}>Пароль</button>
                <button className="filter" onClick={()=>{
                  if(!confirm((u.active?'Заблокировать и завершить все сессии':'Разблокировать')+' · '+u.username+'?'))return
                  void perform(async()=>{await request('users/'+u.id,'PATCH',{...u,active:!u.active});await load()},'Доступ обновлён')
                }}>{u.active?'Заблокировать':'Разблокировать'}</button>
              </>}
              {u.locked_until&&<button className="filter" onClick={()=>perform(async()=>{
                await request('users/'+u.id+'/unlock','POST');await load()
              },'Ограничение снято')}>Снять ограничение входа</button>}
            </div>
          </article>)}
          {!visible.length&&<p>Сотрудники не найдены</p>}
        </section>}
      </>}
      {tab==='Сессии'&&<section className="panel">
        <h2>{admin?'Сессии всех сотрудников':'Мои сессии'}</h2>
        {sessions.map(s=><article key={s.id}>
          <div><b>{s.username}{s.current?' · Текущая сессия':''}</b><small>{s.device||'Устройство неизвестно'}</small></div>
          <div>Вход {dateLabel(s.started)}<small>До {dateLabel(s.expires)}</small></div>
          <button className="filter" onClick={()=>{
            if(confirm('Завершить сессию '+s.username+' на этом устройстве?'))void perform(async()=>{
              await request('sessions/'+s.id,'DELETE')
              if(s.current)exit()
              else await load()
            },'Сессия завершена')
          }}>{s.current?'Выйти':'Завершить'}</button>
        </article>)}
      </section>}
      {tab==='Резервные копии'&&admin&&<section className="panel">
        <div className="sec-actions"><h2>Локальные копии</h2><button className="primary" onClick={()=>perform(async()=>{
          await request('backups','POST');await load()
        },'Копия создана')}><Plus size={14}/>Создать копию</button></div>
        <p>Автоматическая копия создаётся раз в день при работающем приложении. Папка хранения — backups.</p>
        {warning&&<div className="sec-error">{warning}</div>}
        {copies.map(b=><article key={b.file}>
          <div><b>{b.file.includes('-auto-')?'Автоматическая копия':'Копия базы'} · {dateLabel(b.modified_at)}</b><small>{b.file}</small></div>
          <span>{(b.size/1048576).toFixed(2)} МБ</span>
          <button className="filter" onClick={()=>{
            if(confirm('Восстановить '+b.file+'? Текущая база будет сохранена отдельно. Учётные записи и пароли вернутся к состоянию на дату копии. Все сессии завершатся.'))
              void perform(async()=>{await request('backups/restore','POST',{file:b.file});exit()})
          }}>Восстановить</button>
        </article>)}
      </section>}
    </fieldset>
  </section>
}
