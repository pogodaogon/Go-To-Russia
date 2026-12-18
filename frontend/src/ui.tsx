import {StorageMap} from './RackMap'
import { lazy, Suspense } from 'react'
import { Assistant } from "./Assistant"
import { Boxes, Sparkles, Cylinder } from 'lucide-react'
const Tanks=lazy(()=>import('./Tanks'))
const Warehouse3D=lazy(()=>import('./Warehouse3D'))
import { Brand, Header, Overview } from './Workspace'
import { LogOut, Users, PackageMinus, ListChecks, BookMarked, Eye, EyeOff, ArrowUpFromLine } from 'lucide-react'
import { Analytics } from './Analytics'
import { Production } from './Production'
import { ProductionRequests } from './ProductionRequests'
import { Archive } from './Archive'
import { ChartColumnIncreasing } from 'lucide-react'
import { Labels, Scanner, increment } from './Scanner'
import { Barcode } from 'lucide-react'
import { ImportPage } from './ImportPage'
import { FileUp } from 'lucide-react'
import { Security, roles, type User } from './Security'
import { Documents } from './Documents'
import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowDownToLine, ArrowLeftRight, Bell, ChartNoAxesCombined, ChevronDown, CircleAlert, ClipboardList, Command, LayoutDashboard, Package, Plus, Search, Settings2, ShieldCheck, Truck, Warehouse, X } from 'lucide-react'

export type Product = { stock_cost?:string|null; id: number; sku: string; name: string; category: string; unit: string; quantity: number; minimum_quantity: number; purchase_price: string; sale_price: string; weight_kg?:number|string; barcode?: string | null; track_serial?: boolean; track_expiry?: boolean }
type ProductResponse = Omit<Product, 'quantity' | 'minimum_quantity'> & {
  quantity: number | string
  minimum_quantity: number | string
}

function normalizeProduct(product: ProductResponse): Product {
  return {
    ...product,
    quantity: Number(product.quantity),
    minimum_quantity: Number(product.minimum_quantity),
  }
}

function isCritical(product: Product) {
  return product.quantity <= product.minimum_quantity
}

export type ExpiryBatch={id:number;product:string;sku:string;batch_number:string;quantity:number;expires_at:string|null}
type Location = { id: number; code: string; warehouse?:string; rack?:string; shelf?:string; bin?:string }
function formatDate(value:string){const normalized=/(Z|[+-]\d{2}:?\d{2})$/i.test(value)?value:`${value}Z`;return new Date(normalized).toLocaleString('ru-RU')}
function localDeviceId(){let value=localStorage.getItem('nexora-device-id');if(!value){value=globalThis.crypto?.randomUUID?.()||`local-${Date.now()}-${Math.random().toString(36).slice(2)}`;localStorage.setItem('nexora-device-id',value)}return value}
const nav = [
  { section: 'РАБОЧЕЕ МЕСТО', items: [['Обзор', LayoutDashboard], ['Помощник', Sparkles], ['Товары', Package], ['Склад', Warehouse], ['3D-склад', Boxes], ['Цистерны', Cylinder], ['Контрагенты', Users], ['Штрихкоды', Barcode], ['Импорт', FileUp], ['Архив', BookMarked]] },
  { section: 'ОПЕРАЦИИ', items: [['Производство', ClipboardList], ['Заявки на материалы', FileUp], ['Документы', ClipboardList], ['Приемка', ArrowDownToLine], ['Отгрузка', ArrowUpFromLine], ['Перемещения', ArrowLeftRight], ['Списание', PackageMinus], ['Инвентаризация', ListChecks], ['Резервы заказов', BookMarked]] },
  { section: 'АНАЛИТИКА', items: [['Аналитика', ChartColumnIncreasing], ['Отчеты', ChartNoAxesCombined], ['Журнал действий', Activity]] },
] as const

export default function App() {
  const [products, setProducts] = useState<Product[]>([])
  const [page, setPage] = useState('Обзор')
  const [query, setQuery] = useState('')
  const [api, setApi] = useState(false)
  const [currentUser,setCurrentUser]=useState<User|null>(null)
  const [token, setToken] = useState(localStorage.getItem('nexora-token') || '')
  const [compact,collapse]=useState(localStorage.getItem('nx-compact')==='yes')
  const [drawer,toggleDrawer]=useState(false)
  const [popup,setPopup]=useState('')
  const [operationRevision,bumpOperation]=useState(0)
  const [posting,setPosting]=useState(false)
  const [toast,setToast]=useState('')
  const [catalogVisit,setCatalogVisit]=useState(0)
  useEffect(()=>{
    if(!toast)return
    const id=window.setTimeout(()=>setToast(''),3500)
    return ()=>window.clearTimeout(id)
  },[toast])
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      const modal=document.querySelector<HTMLElement>('.overlay .dialog')
      if(e.key==='Escape'){
        if(popup)setPopup('')
        else if(drawer)toggleDrawer(false)
        else modal?.querySelector<HTMLButtonElement>('header button.icon-btn')?.click()
      }
      if(e.key==='Tab'&&modal){
        const items=Array.from(modal.querySelectorAll<HTMLElement>('button,input,textarea,select')).filter(x=>x.offsetWidth&&!x.matches(':disabled'))
        const first=items[0],last=items.at(-1)
        if(!modal.contains(document.activeElement)||document.activeElement===(e.shiftKey?first:last)){
          e.preventDefault()
          ;(e.shiftKey?last:first)?.focus()
        }
      }
      if(token&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase().match(/^[kл]$/i)){
        e.preventDefault()
        if(!modal){toggleDrawer(false);setPopup('search')}
      }
    }
    window.addEventListener('keydown',keys)
    return ()=>window.removeEventListener('keydown',keys)
  },[drawer,popup,token])
  const [dialog, setDialog] = useState(false)
  const [operation, setOperation] = useState('receipt')
  const [locations, setLocations] = useState<Location[]>([])
  const [expiringBatches,setExpiringBatches]=useState<ExpiryBatch[]>([])
  const [batchHistory,setBatchHistory]=useState<{id:number;product_id:number;batch_number:string}[]>([])
  useEffect(()=>{if(!token)return;fetch('/api/batches?include_empty=true',{headers:{Authorization:`Bearer ${token}`}}).then(r=>r.ok?r.json():[]).then(setBatchHistory).catch(()=>setBatchHistory([]))},[token,dialog])
  const [counterpartyOptions, setCounterpartyOptions] = useState<Counterparty[]>([])
  const [recentMovements,setRecentMovements]=useState<MovementRow[]>([])
  const [reservationOptions,setReservationOptions]=useState<{id:number;product_id:number;product:string;order_reference:string;quantity:number;status:string;is_production?:boolean}[]>([])
  const [form, setForm] = useState({product_id:'',quantity:'',reference:'',note:'',source_location_id:'',destination_location_id:'',counterparty_id:'',batch_number:'',expires_at:'',serial_text:'',purchase_price:'',reservation_id:''})
  const [message, setMessage] = useState('')

  function exitSession(){
    if(localStorage.getItem('nexora-token')===token) localStorage.removeItem('nexora-token')
    window.location.reload()
  }
  async function logout(){
    try{
      await fetch('/api/auth/logout',{method:'POST',
        headers:{Authorization:'Bearer '+token,'X-Device-ID':localDeviceId()}})
    }finally{exitSession()}
  }
  useEffect(()=>{
    function changed(event:StorageEvent){
      if(event.key==='nexora-token')window.location.reload()
    }
    window.addEventListener('storage',changed)
    return ()=>window.removeEventListener('storage',changed)
  },[])
  const authorizedFetch = async (path:string, init:RequestInit={}) => { const r=await fetch(`${path}`,{...init,headers:{...init.headers,Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()}}); if(r.status===401){exitSession();throw new Error('Сессия истекла')} if(!r.ok){const body=await r.clone().json().catch(()=>null);throw new Error(typeof body?.detail==='string'?body.detail:'Ошибка запроса')} return r }
  const refreshId=useRef(0)
  async function refresh(){
    const id=++refreshId.current
    try{
      const [items,places,parties,batches,holds,moves]=await Promise.all([
        '/api/products','/api/locations','/api/counterparties',
        '/api/batches?expiring_days=30','/api/reservations','/api/movements'
      ].map(async path=>(await authorizedFetch(path)).json()))
      if(id!==refreshId.current)return
      setProducts(items.map(normalizeProduct))
      setLocations(places);setCounterpartyOptions(parties);setExpiringBatches(batches)
      setReservationOptions(holds);setRecentMovements(moves);setApi(true)
    }catch{if(id===refreshId.current)setApi(false)}
  }
  useEffect(() => { if (!token) return; fetch('/api/auth/me',{headers:{Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()}}).then(async r=>{if(r.status===401){exitSession();return} if(!r.ok)throw new Error(); const profile=await r.json();await refresh();setCurrentUser(profile)}).catch(()=>setApi(false)) }, [token])
  useEffect(() => { if (!token) return; const timer=window.setInterval(()=>{void refresh()},60_000); return ()=>window.clearInterval(timer) }, [token])
  const openOperation = (kind:string,productId='') => { setOperation(kind); setForm({product_id:productId,quantity:'',reference:'',note:'',source_location_id:'',destination_location_id:'',counterparty_id:'',batch_number:'',expires_at:'',serial_text:'',purchase_price:'',reservation_id:''}); setMessage(''); setDialog(true) }
  const submitOperation = async (e:React.FormEvent) => { e.preventDefault(); if(posting)return; setPosting(true);setMessage(''); try { const res=await fetch('/api/movements',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()},body:JSON.stringify({...form,product_id:Number(form.product_id),quantity:Number(form.quantity),source_location_id:form.source_location_id?Number(form.source_location_id):null,destination_location_id:form.destination_location_id?Number(form.destination_location_id):null,counterparty_id:form.counterparty_id?Number(form.counterparty_id):null,batch_number:form.batch_number,expires_at:form.expires_at||null,serial_numbers:form.serial_text.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean),purchase_price:form.purchase_price?Number(form.purchase_price):null,reservation_id:form.reservation_id?Number(form.reservation_id):null,kind:operation})}); const data=await res.json(); if(res.status===401){exitSession()} if(!res.ok) throw new Error(data.detail||'Не удалось провести операцию'); setToast('Операция проведена · '+(data.document||data.id)); setDialog(false);await refresh();bumpOperation(v=>v+1) } catch(err) {setMessage(err instanceof Error?err.message:'Ошибка соединения')} finally{setPosting(false)} }
  const critical = products.filter(isCritical)
  const stockValue = products.reduce((n, p) => n + Number(p.stock_cost), 0)
  const initials = (currentUser?.username||'N').slice(0,2).toUpperCase()
  const createProduct = async (data: Record<string, unknown>) => { const r = await authorizedFetch('/api/products', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }); if (!r.ok) throw new Error((await r.json()).detail || 'Не удалось создать товар'); await refresh() }
  const updateProduct = async (id:number,data:Record<string,unknown>) => {
    if(!currentUser?.finance){delete data.purchase_price;delete data.sale_price}
    const r=await authorizedFetch(`/api/products/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}); if(!r.ok) throw new Error((await r.json()).detail||'Не удалось изменить товар'); await refresh() }
  const createCounterparty = async (data: Record<string, unknown>) => { const r = await authorizedFetch('/api/counterparties', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }); if (!r.ok) throw new Error((await r.json()).detail || 'Не удалось создать контрагента'); await refresh() }
  const updateCounterparty = async (id:number,data:Record<string,unknown>) => { const r=await authorizedFetch(`/api/counterparties/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(!r.ok)throw new Error((await r.json()).detail||'Не удалось изменить контрагента');await refresh() }
  if (!token) return <LoginScreen onAuthenticated={value=>{localStorage.setItem('nexora-token',value);setToken(value)}} />
  if(!currentUser)return <div className="overlay"><div className="dialog"><h2>Подключение к NEXORA</h2><button className="filter" onClick={()=>window.location.reload()}>Повторить подключение</button></div></div>
  const {role,finance}=currentUser
  const warehouse=['admin','manager','warehouse'].includes(role)
  const audit=['admin','manager'].includes(role)
  const ship=warehouse||role==='sales'
  const pages: Record<string,boolean> = {
    'Производство':warehouse,'Заявки на материалы':warehouse,'Архив':audit,'Импорт':audit,'Приемка':warehouse,'Списание':warehouse,'Инвентаризация':warehouse,'Отгрузка':ship,
    'Резервы заказов':ship,'Аналитика':finance,'Отчеты':finance,'Журнал действий':audit,
  }
  function go(label:string,sku=''){
    setPopup('')
    toggleDrawer(false)
    const operation:Record<string,string>={'Приемка':'receipt','Отгрузка':'shipment','Списание':'writeoff'}
    if(operation[label])return openOperation(operation[label])
    setPage(label)
    if(label==="Товары")setCatalogVisit(v=>v+1)
    setQuery(sku)
    window.scrollTo(0,0)
  }
  const find=(sku:string)=>go('Товары',sku)
  const links:{label:string,run:()=>void}[]=nav.flatMap(group=>group.items.filter(([name])=>pages[name]!==false)
    .map(([label])=>({label,run:()=>go(label)})))
  links.push({label:'Настройки',run:()=>go('Настройки')})
  return <div className={'shell'+(compact?' compact':'')+(drawer?' drawer':'')} data-catalog={warehouse} data-parties={audit||role==='sales'} data-finance={finance}><button className="shade" aria-label="Закрыть меню" onClick={()=>toggleDrawer(false)}/>
  <aside className="sidebar"><Brand/><nav>{nav.filter(group=>group.items.some(([label])=>pages[label]!==false)).map(group=><div className="nav-group" key={group.section}><div className="nav-label">{group.section}</div>{group.items.filter(([label])=>pages[label]!==false).map(([label,Icon])=><button key={label} title={label} aria-current={page===label?'page':undefined} onClick={()=>go(label)} className={`nav-item ${page===label?'selected':''}`}><Icon size={17}/><span>{label}</span>{label==='Товары'&&<span className="nav-count">{products.length}</span>}</button>)}</div>)}</nav><div className="sidebar-bottom">
    <button className={'nav-item '+(page==='Настройки'?'selected':'')} title="Настройки" onClick={()=>go('Настройки')}><Settings2 size={18}/><span>Настройки</span></button>
    <div className="user"><button className="account" title={roles[role]} onClick={()=>go('Настройки')}>
      <b>{currentUser.full_name||currentUser.username}</b><small>{roles[role]}</small>
    </button><button className="icon-btn" title="Выйти" aria-label="Выйти" onClick={logout}><LogOut size={18}/></button></div>
  </div></aside>
  <main className="main">
    <Header {...{links,products,critical,find,initials}} batches={expiringBatches} online={api}
      mobile={()=>toggleDrawer(true)} collapse={()=>{localStorage.setItem('nx-compact',compact?'no':'yes');collapse(!compact)}}
      show={popup} setShow={setPopup} profile={()=>go('Настройки')}/>
    {toast&&<div className="toast" role="status">{toast}</div>}
    <div className="content">{page === 'Архив' && audit ? <Archive token={token} device={localDeviceId()} refresh={refresh}/> : page === 'Производство' && warehouse ? <Production token={token} device={localDeviceId()} products={products} locations={locations} refresh={refresh} canManage={audit}/> : page === 'Заявки на материалы' && warehouse ? <ProductionRequests mode="list" token={token} device={localDeviceId()} products={products} locations={locations} refresh={refresh} canManage={audit}/> : page === 'Штрихкоды' ? <Labels token={token} device={localDeviceId()} canPrint={warehouse} products={products} locations={locations} refresh={refresh}/> : page === 'Импорт' && audit ? <ImportPage token={token} device={localDeviceId()} refresh={refresh}/> : page === 'Документы' ? <Documents revision={operationRevision} online={api} finance={finance} token={token} role={currentUser?.role||''} device={localDeviceId()} locations={locations} parties={counterpartyOptions} products={products} reservations={reservationOptions} refresh={refresh}/> : page === 'Товары' ? <Catalog key={catalogVisit} canDelete={audit} refresh={refresh} products={products} token={token} onCreate={createProduct} onUpdate={updateProduct} query={query} setQuery={setQuery}/> : page === 'Контрагенты' ? <Counterparties canDelete={audit} refresh={refresh} revision={operationRevision} token={token} onCreate={createCounterparty} onUpdate={updateCounterparty}/> : page === 'Журнал действий' ? <AuditHistory revision={operationRevision} token={token}/> : page === 'Перемещения' ? <MovementHistory revision={recentMovements} token={token} onNew={()=>openOperation('transfer')} onCreateAudit={false}/> : page === 'Инвентаризация' ? <InventoryPage revision={operationRevision} token={token} products={products} locations={locations} onSaved={refresh}/> : page === 'Помощник' ? <Assistant account={currentUser.username} parties={counterpartyOptions} {...{products,go,refresh,token,warehouse}} online={api} moves={recentMovements} holds={reservationOptions} batches={expiringBatches}/> : page === 'Цистерны' ? <Suspense fallback={<p>Загрузка…</p>}><Tanks account={currentUser.username} holds={reservationOptions} {...{products,token,warehouse,go,refresh}} moves={recentMovements} parties={counterpartyOptions} online={api} open={openOperation}/></Suspense> : page === '3D-склад' ? <Suspense fallback={<p>Загрузка 3D…</p>}><Warehouse3D moves={recentMovements} {...{token,locations,products,go,refresh}} online={api} batches={expiringBatches} holds={reservationOptions}/></Suspense> : page === 'Склад' ? <WarehousePage products={products} go={go} canDelete={audit} revision={operationRevision} token={token} locations={locations} onRefresh={refresh}/> : page === 'Аналитика' && finance ? <Analytics products={products} key={operationRevision} token={token}/> : page === 'Отчеты' ? <ReportsPage revision={operationRevision} token={token}/> : page === 'Резервы заказов' ? <ReservationsPage revision={operationRevision} token={token} products={products} onRefresh={refresh}/> : page === 'Настройки' ? <Security token={token} user={currentUser} device={localDeviceId()} exit={exitSession}/> : <Overview {...{products,critical,find,stockValue,finance,warehouse,ship,go}} batches={expiringBatches}
    moves={recentMovements} locations={locations.length} open={openOperation} notify={()=>setPopup('alerts')} online={api}/>}
  {dialog && <div className="overlay"><section className="dialog"><header><div><h2>{operation === 'receipt' ? 'Приемка товара' : operation === 'transfer' ? 'Перемещение товара' : operation === 'shipment' ? 'Отгрузка товара' : 'Списание товара'}</h2><p>Складской документ</p></div><button type="button" className="icon-btn" disabled={posting} onClick={() => setDialog(false)}><X size={18}/></button></header><form onSubmit={submitOperation}>
  <Scanner focus products={products} locations={locations}
    onProduct={p=>{
      if(form.product_id&&form.product_id!==String(p.id))throw Error('Для нескольких товаров используйте раздел «Документы»')
      setForm(f=>({...f,product_id:String(p.id),quantity:increment(f.quantity)}))
    }}
    onLocation={l=>{
      if(operation==='transfer'&&form.source_location_id===String(l.id))throw Error('Выберите другую ячейку назначения')
      const field=operation==='receipt'||(operation==='transfer'&&form.source_location_id)?'destination_location_id':'source_location_id'
      setForm(f=>({...f,[field]:String(l.id)}))
    }}/>
  <label>Товар<select required value={form.product_id} onChange={e => setForm({...form,product_id:e.target.value,quantity:'',serial_text:'',batch_number:'',expires_at:'',reservation_id:'',purchase_price:''})}><option value="">Выберите товар</option>{products.map(p => <option key={p.id} value={p.id}>{p.name} · {p.sku} · остаток {p.quantity}</option>)}</select></label><div className="dialog-row"><label>Количество<input placeholder="Например: 5" required type="number" min="0.001" step="0.001" value={form.quantity} onChange={e => setForm({...form,quantity:e.target.value})}/></label><label>Номер документа<input placeholder="Например: НАК-001" value={form.reference} onChange={e => setForm({...form,reference:e.target.value})}/></label></div>{(operation === 'transfer' || operation === 'shipment' || operation === 'writeoff') && <label>Исходная ячейка<select value={form.source_location_id} onChange={e => setForm({...form,source_location_id:e.target.value})}><option value="">{operation==='transfer'?'Выберите ячейку':'Автоматически, если ячейка одна'}</option>{locations.map(l => <option key={l.id} value={l.id}>{l.code}</option>)}</select></label>}{(operation === 'transfer' || operation === 'receipt') && <label>Целевая ячейка<select value={form.destination_location_id} onChange={e => setForm({...form,destination_location_id:e.target.value})}><option value="">{operation==='transfer'?'Выберите ячейку':'Без адреса (MAIN-UNASSIGNED)'}</option>{locations.map(l => <option key={l.id} value={l.id}>{l.code}</option>)}</select></label>}{(operation==='receipt'||operation==='shipment')&&<label>{operation==='receipt'?'Поставщик':'Заказчик'}<select value={form.counterparty_id} onChange={e=>setForm({...form,counterparty_id:e.target.value})}><option value="">Без контрагента</option>{counterpartyOptions.filter(c=>c.kind===(operation==='receipt'?'supplier':'customer')||c.kind==='both').map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}{finance&&operation==='receipt'&&<label>Закупочная цена за единицу<input placeholder="Например: 3500" type="number" min="0" step="0.01" value={form.purchase_price} onChange={e=>setForm({...form,purchase_price:e.target.value})}/></label>}{operation==='shipment'&&<label>Списать резерв заказа<select value={form.reservation_id} onChange={e=>setForm({...form,reservation_id:e.target.value})}><option value="">Без резерва</option>{reservationOptions.filter(r=>!r.is_production&&r.status==='active'&&r.product_id===Number(form.product_id)).map(r=><option key={r.id} value={r.id}>{r.order_reference} · резерв {r.quantity}</option>)}</select></label>}{(operation==='receipt'||operation==='shipment'||operation==='writeoff')&&<div className="dialog-row"><label>Номер партии<input list="operation-batches" placeholder="Выберите или введите номер" value={form.batch_number} onChange={e=>setForm({...form,batch_number:e.target.value})}/></label><datalist id="operation-batches">{batchHistory.filter(b=>b.product_id===Number(form.product_id)).map(b=><option key={b.id} value={b.batch_number}/>)}</datalist>{operation==='receipt'&&<label>Срок годности<input type="date" value={form.expires_at} onChange={e=>setForm({...form,expires_at:e.target.value})}/></label>}</div>}{products.find(p=>String(p.id)===form.product_id)?.track_serial&&<label>Серийные номера<textarea rows={3} placeholder="По одному на строку" value={form.serial_text} onChange={e=>setForm({...form,serial_text:e.target.value})}/></label>}<label>Примечание<input placeholder="Например: Поставка по заказу" value={form.note} onChange={e => setForm({...form,note:e.target.value})}/></label>{message && <div className="form-message">{message}</div>}<div className="dialog-actions"><button type="button" className="filter" disabled={posting} onClick={() => setDialog(false)}>Отмена</button><button type="submit" className="primary" disabled={posting}>{posting?'Проведение…':'Провести операцию'}</button></div></form></section></div>}</div></main></div>
}

const emptyProduct = {sku:'',name:'',category:'',unit:'шт.',barcode:'',quantity:'0',minimum_quantity:'0',purchase_price:'0',sale_price:'0',weight_kg:'0'}
const emptyParty = {name:'',kind:'supplier',inn:'',kpp:'',phone:'',email:'',address:'',notes:''}
async function deleteRecord(token:string,url:string,label:string,refresh:()=>Promise<unknown>){if(!window.confirm(`Переместить ${label} в архив? При необходимости запись можно будет восстановить.`))return;try{const r=await fetch(url,{method:'DELETE',headers:{Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()}});if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(typeof d.detail==='string'?d.detail:'Не удалось удалить запись')}await refresh()}catch(e){window.alert(e instanceof Error?e.message:'Ошибка соединения')}}
type CatalogProps = { canDelete:boolean; refresh:()=>Promise<unknown>; products: Product[]; token: string; onCreate: (data: Record<string, unknown>) => Promise<void>; onUpdate:(id:number,data:Record<string,unknown>)=>Promise<void>; query: string; setQuery: (value: string) => void }
function Catalog({products, token, canDelete, refresh, onCreate, onUpdate, query, setQuery}: CatalogProps) {
  const [form, setForm] = useState(emptyProduct)
  const [open,setOpen]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[editingId,setEditingId]=useState<number|null>(null)
  const [category,choose]=useState('')
  const [low,onlyLow]=useState(false)
  const shown=products.filter(p=>(!category||p.category===category)&&(!low||isCritical(p))).filter(p=>`${p.name} ${p.sku} ${p.category} ${p.barcode||''}`.toLowerCase().includes(query.toLowerCase()))
  async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');try{if(editingId){await onUpdate(editingId,{sku:form.sku,name:form.name,category:form.category||'Без категории',unit:form.unit,barcode:form.barcode.trim()||null,weight_kg:Number(form.weight_kg),minimum_quantity:Number(form.minimum_quantity),purchase_price:Number(form.purchase_price),sale_price:Number(form.sale_price),track_expiry:Boolean((form as any).track_expiry),track_serial:Boolean((form as any).track_serial)})}else{await onCreate({...form,barcode:form.barcode.trim()||null,weight_kg:Number(form.weight_kg),quantity:Number(form.quantity),minimum_quantity:Number(form.minimum_quantity),purchase_price:Number(form.purchase_price),sale_price:Number(form.sale_price),category:form.category||'Без категории'})}setOpen(false);setEditingId(null);setForm(emptyProduct)}catch(err){setError(err instanceof Error?err.message:'Ошибка')}finally{setBusy(false)}}
  function edit(p:Product){setError('');setEditingId(p.id);setForm({...form,sku:p.sku,name:p.name,category:p.category,unit:p.unit,barcode:p.barcode||'',quantity:String(p.quantity),minimum_quantity:String(p.minimum_quantity),purchase_price:String(p.purchase_price),sale_price:String(p.sale_price),weight_kg:String(p.weight_kg||0),...({track_expiry:p.track_expiry,track_serial:p.track_serial} as any)});setOpen(true)}
  return <><div className="welcome"><div><div className="eyebrow">КАТАЛОГ И ОСТАТКИ</div><h1>Товары</h1><p>Управление номенклатурой и порогами пополнения.</p></div><button className="primary catalog-edit" onClick={()=>{setError('');setForm(emptyProduct);setEditingId(null);setOpen(true)}}><Plus size={17}/> Добавить товар</button></div><section className="panel stock-panel"><div className="toolbar"><div className="search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название, артикул или штрихкод"/></div><select aria-label="Категория" value={category} onChange={e=>choose(e.target.value)}>
    <option value="">Все категории</option>{Array.from(new Set(products.map(p=>p.category))).sort().map(c=><option key={c}>{c}</option>)}
  </select><button className="filter" aria-pressed={low} onClick={()=>onlyLow(!low)}>Низкий остаток</button>
  <button className="filter" onClick={()=>{choose('');onlyLow(false);setQuery('')}}>Сбросить</button>
  <span className="muted">{shown.length} позиций</span></div><div className="table-wrap"><table><thead><tr><th>ТОВАР</th><th>АРТИКУЛ / ШТРИХКОД</th><th>КАТЕГОРИЯ</th><th>ВЕС ЕД.</th><th>ОСТАТОК</th><th>МИНИМУМ</th><th className="financial">ЗАКУПОЧНАЯ ЦЕНА</th><th>СРОК / СЕРИЙНЫЙ №</th><th></th></tr></thead><tbody>{shown.map(p=><tr key={p.id}><td><b>{p.name}</b></td><td className="mono">{p.sku}<small className="muted">{p.barcode||'—'}</small></td><td>{p.category}</td><td>{p.weight_kg||0} кг</td><td className={isCritical(p)?'negative':''}><b>{p.quantity}</b> {p.unit}</td><td>{p.minimum_quantity} {p.unit}</td><td className="financial">{Number(p.purchase_price).toLocaleString('ru-RU')} ₽</td><td>{p.track_expiry?'Срок годности ':''}{p.track_serial?'Серийный учет':''}{!p.track_expiry&&!p.track_serial?'—':''}</td><td><button className="filter catalog-edit" onClick={()=>edit(p)}>Изменить</button>{canDelete&&<button className="filter" onClick={()=>deleteRecord(token,`/api/products/${p.id}`,`товар «${p.name}»`,refresh)}>В архив</button>}</td></tr>)}{!shown.length&&<tr><td colSpan={9} className="empty">Товаров по запросу не найдено</td></tr>}</tbody></table></div></section>{open&&<div className="overlay"><section className="dialog"><header><div><h2>{editingId?'Изменить товар':'Новый товар'}</h2><p>Карточка номенклатуры</p></div><button className="icon-btn" type="button" onClick={()=>setOpen(false)}><X size={18}/></button></header><form onSubmit={submit}><label>Наименование<input placeholder="Например: Лист стальной 2 мм" required maxLength={200} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><div className="dialog-row"><label>Внутренний артикул<input placeholder="Например: MET-001" required value={form.sku} onChange={e=>setForm({...form,sku:e.target.value})}/></label><label>Штрихкод<input placeholder="Например: 1234567890123" value={form.barcode} onChange={e=>setForm({...form,barcode:e.target.value||''})}/></label></div><div className="dialog-row"><label>Категория<input placeholder="Например: Металлопрокат" value={form.category} onChange={e=>setForm({...form,category:e.target.value})}/></label><label>Единица<select value={form.unit} onChange={e=>setForm({...form,unit:e.target.value})}>{['шт.','кг','л','упак.'].map(x=><option key={x}>{x}</option>)}</select></label></div><div className="dialog-row"><label>{editingId?'Текущий остаток':'Начальный остаток'}<input type="number" min="0" step="0.001" value={form.quantity} onChange={e=>setForm({...form,quantity:e.target.value})} readOnly={Boolean(editingId)}/></label><label>Минимальный остаток<input placeholder="Например: 3" type="number" min="0" step="0.001" value={form.minimum_quantity} onChange={e=>setForm({...form,minimum_quantity:e.target.value})}/></label></div><div className="dialog-row"><label>Вес единицы (кг)<input placeholder="Например: 49" type="number" min="0" step="0.001" value={form.weight_kg} onChange={e=>setForm({...form,weight_kg:e.target.value})}/></label><span></span></div><div className="dialog-row financial"><label>Закупочная цена<input placeholder="Например: 3500" type="number" min="0" step="0.01" value={form.purchase_price} onChange={e=>setForm({...form,purchase_price:e.target.value})}/></label><label>Цена продажи<input placeholder="Например: 4500" type="number" min="0" step="0.01" value={form.sale_price} onChange={e=>setForm({...form,sale_price:e.target.value})}/></label></div><label className="checkline"><input type="checkbox" checked={Boolean((form as any).track_expiry)} onChange={e=>setForm({...form,...({track_expiry:e.target.checked} as any)})}/> Учитывать срок годности</label><label className="checkline"><input type="checkbox" checked={Boolean((form as any).track_serial)} onChange={e=>setForm({...form,...({track_serial:e.target.checked} as any)})}/> Учитывать серийные номера</label>{error&&<div className="form-message">{error}</div>}<div className="dialog-actions"><button className="filter" type="button" onClick={()=>setOpen(false)}>Отмена</button><button className="primary" disabled={busy}>{busy?'Сохранение…':editingId?'Сохранить изменения':'Создать товар'}</button></div></form></section></div>}</>
}

export type Counterparty = {id:number;name:string;kind:string;inn:string;kpp:string;phone:string;email:string;address:string;notes:string}
function Counterparties({revision,token,onCreate,onUpdate,canDelete,refresh}:{canDelete:boolean;refresh:()=>Promise<unknown>;revision:number;token:string;onCreate:(data:Record<string,unknown>)=>Promise<void>;onUpdate:(id:number,data:Record<string,unknown>)=>Promise<void>}){
 const [rows,setRows]=useState<Counterparty[]>([]),[query,setQuery]=useState(''),[open,setOpen]=useState(false),[error,setError]=useState('')
 const [form,setForm]=useState(emptyParty),[selected,setSelected]=useState<Counterparty|null>(null),[ops,setOps]=useState<MovementRow[]>([]),[editingId,setEditingId]=useState<number|null>(null)
 const load=()=>fetch('/api/counterparties',{headers:{Authorization:`Bearer ${token}`}}).then(async r=>{if(!r.ok)throw new Error('Не удалось загрузить список');setRows(await r.json())}).catch(e=>setError(e.message))
 useEffect(()=>{load();fetch('/api/movements',{headers:{Authorization:`Bearer ${token}`}}).then(r=>r.ok?r.json():[]).then(setOps).catch(()=>setOps([]))},[token,revision])
 async function submit(e:React.FormEvent){e.preventDefault();setError('');try{if(editingId)await onUpdate(editingId,form);else await onCreate(form);setOpen(false);setEditingId(null);setForm(emptyParty);await load()}catch(e){setError(e instanceof Error?e.message:'Ошибка')}}
 function editRow(x:Counterparty){setError('');setEditingId(x.id);setForm({name:x.name,kind:x.kind,inn:x.inn,kpp:x.kpp,phone:x.phone,email:x.email,address:x.address,notes:x.notes});setOpen(true)}
 const shown=rows.filter(x=>`${x.name} ${x.inn} ${x.phone}`.toLowerCase().includes(query.toLowerCase()))
 return <><div className="welcome"><div><div className="eyebrow">ПОСТАВЩИКИ И ЗАКАЗЧИКИ</div><h1>Контрагенты</h1><p>Контактные данные для приемки и отгрузки.</p></div><button className="primary party-edit" onClick={()=>{setError('');setForm(emptyParty);setEditingId(null);setOpen(true)}}><Plus size={17}/> Добавить контрагента</button></div><section className="panel stock-panel"><div className="toolbar"><div className="search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Название, ИНН или телефон"/></div><span className="muted">{shown.length} записей</span></div><div className="table-wrap"><table><thead><tr><th>НАИМЕНОВАНИЕ</th><th>ТИП</th><th>ИНН / КПП</th><th>ТЕЛЕФОН</th><th>EMAIL</th><th>АДРЕС</th><th>ОПЕРАЦИИ</th><th></th></tr></thead><tbody>{shown.map(x=><tr key={x.id} onClick={()=>setSelected(x)} style={{cursor:'pointer'}}><td><b>{x.name}</b></td><td>{x.kind==='supplier'?'Поставщик':x.kind==='customer'?'Заказчик':'Поставщик и заказчик'}</td><td className="mono">{x.inn||'—'}{x.kpp&&<small className="muted">{x.kpp}</small>}</td><td>{x.phone||'—'}</td><td>{x.email||'—'}</td><td>{x.address||'—'}</td><td>{ops.filter(o=>o.counterparty_id===x.id).length}</td><td><button className="filter party-edit" onClick={e=>{e.stopPropagation();editRow(x)}}>Изменить</button>{canDelete&&<button className="filter" onClick={e=>{e.stopPropagation();void deleteRecord(token,`/api/counterparties/${x.id}`,`контрагента «${x.name}»`,async()=>{setSelected(null);await Promise.all([load(),refresh()])})}}>В архив</button>}</td></tr>)}{!shown.length&&<tr><td colSpan={8} className="empty">Контрагенты пока не добавлены</td></tr>}</tbody></table></div></section>{selected&&<section className="panel stock-panel" style={{marginTop:16}}><div className="panel-head"><div><h2>История: {selected.name}</h2><p>Связанные приемки и отгрузки</p></div><button className="filter" onClick={()=>setSelected(null)}>Закрыть</button></div><div className="table-wrap"><table><thead><tr><th>ДАТА</th><th>ОПЕРАЦИЯ</th><th>ТОВАР</th><th>КОЛИЧЕСТВО</th><th>ДОКУМЕНТ</th></tr></thead><tbody>{ops.filter(o=>o.counterparty_id===selected.id).map(o=><tr key={o.id}><td>{formatDate(o.created_at)}</td><td>{o.kind}</td><td>{o.product}</td><td>{o.quantity}</td><td>{o.reference||'—'}</td></tr>)}{!ops.some(o=>o.counterparty_id===selected.id)&&<tr><td colSpan={5} className="empty">Операций с контрагентом пока нет</td></tr>}</tbody></table></div></section>}{open&&<div className="overlay"><section className="dialog"><header><div><h2>{editingId?'Изменить контрагента':'Новый контрагент'}</h2><p>Реквизиты и контактная информация</p></div><button className="icon-btn" type="button" onClick={()=>setOpen(false)}><X size={18}/></button></header><form onSubmit={submit}><label>Наименование<input placeholder="Например: Лист стальной 2 мм" required value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label><label>Тип<select value={form.kind} onChange={e=>setForm({...form,kind:e.target.value})}><option value="supplier">Поставщик</option><option value="customer">Заказчик</option><option value="both">Поставщик и заказчик</option></select></label><div className="dialog-row"><label>ИНН<input placeholder="10 или 12 цифр" value={form.inn} onChange={e=>setForm({...form,inn:e.target.value})}/></label><label>КПП<input placeholder="9 цифр" value={form.kpp} onChange={e=>setForm({...form,kpp:e.target.value})}/></label></div><div className="dialog-row"><label>Телефон<input placeholder="Например: +7 999 123-45-67" value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label><label>Email<input placeholder="Например: name@example.ru" type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label></div><label>Адрес<input placeholder="Например: Москва, ул. Примерная, 1" value={form.address} onChange={e=>setForm({...form,address:e.target.value})}/></label><label>Заметки<input placeholder="Например: Контактное лицо" value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label>{error&&<div className="form-message">{error}</div>}<div className="dialog-actions"><button className="filter" type="button" onClick={()=>setOpen(false)}>Отмена</button><button className="primary">{editingId?'Сохранить изменения':'Сохранить'}</button></div></form></section></div>}</>
}


export type MovementRow={purchase_price?:string|number|null;actor?:string|null;source_location_id?:number|null;destination_location_id?:number|null;id:number;quantity_delta:number;product:string;sku:string;counterparty_id?:number|null;counterparty?:string|null;batch_number?:string;kind:string;quantity:number;reference:string;note:string;created_at:string}
function MovementHistory({revision,token,onNew,onCreateAudit}:{revision:MovementRow[];token:string;onNew:()=>void;onCreateAudit:boolean}){
 const [term,search]=useState('')
 const [rows,setRows]=useState<MovementRow[]>([]),[error,setError]=useState('')
 useEffect(()=>{let active=true;fetch('/api/movements',{headers:{Authorization:`Bearer ${token}`}}).then(async r=>{if(!r.ok)throw new Error('Не удалось загрузить журнал');const data=await r.json();if(active){setRows(data);setError("")}}).catch(e=>active&&setError(e.message));return ()=>{active=false}},[token,revision])
 const names:Record<string,string>={reversal:'Сторно',supplier_return:'Возврат поставщику',customer_return:'Возврат от покупателя',receipt:'Приемка',shipment:'Отгрузка',writeoff:'Списание',transfer:'Перемещение',adjustment:'Корректировка',opening:'Начальный остаток'}
 const filtered=rows.filter(r=>Object.values(r).join(' ').toLowerCase().includes(term.trim().toLowerCase()))
 return <><div className="welcome"><div><div className="eyebrow">ДОКУМЕНТЫ СКЛАДА</div><h1>{onCreateAudit?'Журнал действий':'Перемещения'}</h1><p>История движения товаров с датой, количеством и основанием.</p></div><button className="primary catalog-edit" onClick={onNew}><Plus size={17}/> Переместить товар</button></div><section className="panel stock-panel"><div className="toolbar"><div className="search"><Search size={16}/><input type="search" value={term} onChange={e=>search(e.target.value)} placeholder="Поиск по журналу"/></div><span className="muted">Найдено · {filtered.length}</span></div><div className="table-wrap"><table><thead><tr><th>ДАТА И ВРЕМЯ</th><th>ОПЕРАЦИЯ</th><th>ТОВАР</th><th>АРТИКУЛ</th><th>КОНТРАГЕНТ</th><th>ПАРТИЯ</th><th>КОЛИЧЕСТВО</th><th>ДОКУМЕНТ</th><th>ПРИМЕЧАНИЕ</th></tr></thead><tbody>{filtered.map(x=><tr key={x.id}><td>{formatDate(x.created_at)}</td><td><span className="status good">{names[x.kind]||x.kind}</span></td><td><b>{x.product}</b></td><td className="mono">{x.sku}</td><td>{x.counterparty||'—'}</td><td>{x.batch_number||'—'}</td><td>{Number(x.quantity_delta)>0?'+':''}{Number(x.quantity_delta)<0?'-':''}{x.quantity}</td><td>{x.reference||'—'}</td><td>{x.note||'—'}</td></tr>)}{!filtered.length&&<tr><td colSpan={9} className="empty">{error||'Нет совпадений'}</td></tr>}</tbody></table></div></section></>
}


type CountRow={id:number;product:string;sku:string;location?:string|null;expected:number;actual:number;difference:number;note:string;created_at:string}
type SheetItem={product_id:number;sku:string;name:string;category:string;unit:string;location_id:number|null;location:string|null;expected:number;actual:string}
function InventoryPage({revision,token,products,locations,onSaved}:{revision:number;token:string;products:Product[];locations:Location[];onSaved:()=>Promise<void>}){
 const [rows,setRows]=useState<CountRow[]>([]),[productId,setProductId]=useState(''),[locationId,setLocationId]=useState(''),[actual,setActual]=useState(''),[note,setNote]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [category,setCategory]=useState(''),[sheetLocation,setSheetLocation]=useState(''),[sheetItems,setSheetItems]=useState<SheetItem[]>([]),[sheetNote,setSheetNote]=useState(''),[sheetMessage,setSheetMessage]=useState(''),[sheetBusy,setSheetBusy]=useState(false)
 const load=()=>fetch('/api/inventory',{headers:{Authorization:`Bearer ${token}`}}).then(async r=>{if(!r.ok)throw new Error('Не удалось загрузить ведомости');setRows(await r.json())}).catch(e=>setError(e.message))
 useEffect(()=>{load()},[token,revision])
 const [snapshot,setSnapshot]=useState<{key:string,value:number}|null>(null)
 const [retry,reloadCount]=useState(0)
 const countKey=productId+'@'+locationId
 useEffect(()=>{
   setSnapshot(null)
   if(!productId)return
   const controller=new AbortController()
   const q=new URLSearchParams({product_id:productId})
   if(locationId)q.set('location_id',locationId)
   fetch('/api/inventory/sheet?'+q,{headers:{Authorization:'Bearer '+token},signal:controller.signal})
     .then(async r=>{
       if(!r.ok)throw Error()
       const rows=await r.json()
       if(rows.length!==1||rows[0].product_id!==Number(productId))throw Error()
       if(!controller.signal.aborted)setSnapshot({key:countKey,value:Number(rows[0].expected)})
     }).catch(()=>{if(!controller.signal.aborted)setError('Не удалось загрузить учётный остаток')})
   return ()=>controller.abort()
 },[countKey,token,retry])
 async function submit(e:React.FormEvent){e.preventDefault();if(!snapshot||snapshot.key!==countKey)return;setBusy(true);setError('');try{const r=await fetch('/api/inventory',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()},body:JSON.stringify({product_id:Number(productId),location_id:locationId?Number(locationId):null,actual:Number(actual),expected:snapshot.value,note})});const d=await r.json();if(!r.ok){if(r.status===409)setSnapshot(null);throw new Error(d.detail||'Не удалось сохранить пересчет')};setActual('');setProductId('');setNote('');setLocationId('');await Promise.all([load(),onSaved()])}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}}
 async function createSheet(){setSheetBusy(true);setSheetMessage('');setError('');try{const q=new URLSearchParams();if(category)q.set('category',category);if(sheetLocation)q.set('location_id',sheetLocation);const r=await fetch(`/api/inventory/sheet?${q}`,{headers:{Authorization:`Bearer ${token}`}});const d=await r.json();if(!r.ok)throw new Error(d.detail||'Не удалось сформировать ведомость');setSheetItems(d.map((x:Omit<SheetItem,'actual'>)=>({...x,actual:''})));setSheetMessage(`Ведомость загружена: ${d.length} позиций`)}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setSheetBusy(false)}}
 async function submitSheet(){if(!sheetItems.length)return;const missing=sheetItems.filter(x=>x.actual==='');if(missing.length){setError(`Заполните фактическое количество по всем строкам ведомости (${missing.length} осталось)`);return}setSheetBusy(true);setError('');setSheetMessage('');try{const counts=sheetItems.map(x=>({product_id:x.product_id,location_id:x.location_id,actual:Number(x.actual),expected:x.expected,note:sheetNote}));const r=await fetch('/api/inventory/sheet',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()},body:JSON.stringify({counts})});const d=await r.json();if(!r.ok){setSheetMessage(d.detail||'Не удалось провести ведомость');return};setSheetMessage(`Пересчитано строк: ${d.counted}`);setSheetItems([]);setSheetNote('');await Promise.all([load(),onSaved()])}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setSheetBusy(false)}}
 const categories=[...new Set(products.map(p=>p.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ru'))
 return <><div className="welcome"><div><div className="eyebrow">СВЕРКА УЧЕТА С ФАКТОМ</div><h1>Инвентаризация</h1><p>Создайте ведомость по всему складу, категории или зоне хранения.</p></div></div><section className="panel stock-panel" style={{padding:18,marginBottom:16}}><div className="panel-head"><div><h2>Сформировать ведомость</h2><p>Выберите область пересчета и внесите фактические количества в таблице.</p></div></div><div className="toolbar"><label className="filter-label">Категория<select disabled={!!sheetItems.length||sheetBusy} value={category} onChange={e=>setCategory(e.target.value)}><option value="">Все категории</option>{categories.map(x=><option key={x}>{x}</option>)}</select></label>{!sheetItems.length&&<Scanner products={[]} locations={locations} onProduct={()=>{}} onLocation={l=>setSheetLocation(String(l.id))}/>}<label className="filter-label">Зона<select disabled={!!sheetItems.length||sheetBusy} value={sheetLocation} onChange={e=>setSheetLocation(e.target.value)}><option value="">Весь склад</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>{sheetItems.length>0?<button className="filter" disabled={sheetBusy} onClick={()=>{if(sheetItems.some(x=>x.actual!=='')&&!confirm("Сбросить введённый пересчёт?"))return;setSheetItems([]);setSheetMessage('');setSheetNote('');setError('')}}>Сбросить ведомость</button>:<button className="primary" disabled={sheetBusy} onClick={createSheet}>{sheetBusy?'Загрузка…':'Загрузить ведомость'}</button>}</div>{sheetMessage&&<div className="form-message">{sheetMessage}</div>}{sheetItems.length>0&&<>
  <Scanner products={products} locations={locations} onProduct={p=>{
    if(!sheetItems.some(x=>x.product_id===p.id))throw Error('Товар отсутствует в ведомости')
    setSheetItems(items=>items.map(x=>x.product_id===p.id?{...x,actual:increment(x.actual)}:x))
  }}/><label className="sheet-note">Комментарий ведомости<input value={sheetNote} onChange={e=>setSheetNote(e.target.value)} placeholder="Например: пересчет зоны A"/></label><div className="table-wrap"><table><thead><tr><th>АРТИКУЛ</th><th>ТОВАР</th><th>КАТЕГОРИЯ</th><th>АДРЕС</th><th>УЧТЕНО</th><th>ФАКТ</th></tr></thead><tbody>{sheetItems.map((item,index)=><tr key={`${item.product_id}-${item.location_id||0}`}><td className="mono">{item.sku}</td><td>{item.name}</td><td>{item.category}</td><td>{item.location||'Весь склад'}</td><td>{item.expected} {item.unit}</td><td><input aria-label={`Фактическое количество ${item.name}`} type="number" min="0" step="0.001" value={item.actual} onChange={e=>setSheetItems(items=>items.map((x,i)=>i===index?{...x,actual:e.target.value}:x))}/></td></tr>)}</tbody></table></div><div className="sheet-footer"><span>{sheetItems.length} позиций</span><button className="primary" disabled={sheetBusy} onClick={submitSheet}>{sheetBusy?'Проведение…':'Провести ведомость'}</button></div></>}</section><div className="grid"><section className="panel" style={{padding:18}}><div className="panel-head"><div><h2>Быстрый пересчет</h2><p>Корректировка одной позиции.</p></div></div><form className="count-form" onSubmit={submit}>
  <Scanner products={products} locations={locations} onProduct={p=>{
    if(productId&&productId!==String(p.id))throw Error('Завершите пересчёт выбранной позиции')
    setProductId(String(p.id));setActual(increment)
  }} onLocation={l=>{if(locationId!==String(l.id))setActual('');setLocationId(String(l.id))}}/>
  <label>Товар<select required value={productId} onChange={e=>{setProductId(e.target.value);setActual('')}}><option value="">Выберите товар</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · учтено {p.quantity} {p.unit}</option>)}</select></label><label>Зона пересчета<select value={locationId} onChange={e=>{setActual('');setLocationId(e.target.value)}}><option value="">Весь склад по товару</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label> {productId&&<div>{snapshot?.key===countKey?'Учтено в выбранной зоне · '+snapshot.value:'Остаток не подтверждён'} <button className="filter" type="button" disabled={busy} onClick={()=>{setActual('');setError('');setSnapshot(null);reloadCount(v=>v+1)}}>Обновить остаток</button></div>}<label>Фактическое количество<input required type="number" min="0" step="0.001" value={actual} onChange={e=>setActual(e.target.value)}/></label><label>Комментарий<input placeholder="Например: Пересчитано вручную" value={note} onChange={e=>setNote(e.target.value)}/></label>{error&&<div className="form-message">{error}</div>}<button className="primary" disabled={busy||snapshot?.key!==countKey}>{busy?'Сохранение…':'Сохранить результат'}</button></form></section><section className="panel attention" style={{padding:18}}><div className="panel-head"><div><h2>История пересчетов</h2><p>Последние зарегистрированные расхождения</p></div><span className="badge">{rows.length}</span></div><div className="table-wrap"><table><thead><tr><th>ДАТА</th><th>ТОВАР / ЗОНА</th><th>УЧТЕНО</th><th>ФАКТ</th><th>РАЗНИЦА</th></tr></thead><tbody>{rows.slice(0,8).map(r=><tr key={r.id}><td>{formatDate(r.created_at)}</td><td><b>{r.product}</b><small className="muted">{r.sku} · {r.location||'весь склад'}</small></td><td>{r.expected}</td><td>{r.actual}</td><td className={r.difference<0?'negative':'positive'}>{r.difference>0?'+':''}{r.difference}</td></tr>)}{!rows.length&&<tr><td colSpan={5} className="empty">Записей пока нет</td></tr>}</tbody></table></div></section></div></>
}

type AuditRow={id:number;actor:string;device:string;action:string;entity:string;entity_id:number;details:string;created_at:string}
function AuditHistory({revision,token}:{revision:number;token:string}){
 const [term,search]=useState('')
 const [rows,setRows]=useState<AuditRow[]>([]),[error,setError]=useState('')
 const [more,setMore]=useState(false),[loading,setLoading]=useState(false)
 const generation=useRef(0)
 async function fetchPage(q:string,offset:number,signal?:AbortSignal){
   const params=new URLSearchParams({q,offset:String(offset),limit:'100'})
   const r=await fetch('/api/audit?'+params,{headers:{Authorization:`Bearer ${token}`},signal})
   if(!r.ok)throw new Error('Не удалось загрузить журнал аудита')
   return await r.json() as AuditRow[]
 }
 useEffect(()=>{
   const controller=new AbortController()
   const current=++generation.current
   setLoading(true);setError('');setRows([]);setMore(false)
   const timer=window.setTimeout(async()=>{
     try{const data=await fetchPage(term.trim(),0,controller.signal)
       if(current===generation.current){setRows(data);setMore(data.length===100)}
     }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Ошибка соединения')}
     finally{if(!controller.signal.aborted)setLoading(false)}
   },250)
   return ()=>{controller.abort();window.clearTimeout(timer)}
 },[term,token,revision])
 async function loadMore(){
   const current=generation.current
   setLoading(true)
   try{const data=await fetchPage(term.trim(),rows.length)
     if(current===generation.current){setRows(prev=>[...prev,...data]);setMore(data.length===100)}
   }catch(e){if(current===generation.current)setError(e instanceof Error?e.message:'Ошибка соединения')}
   finally{if(current===generation.current)setLoading(false)}
 }
 return <><div className="welcome"><div><div className="eyebrow">КТО, КОГДА И ЧТО ИЗМЕНИЛ</div><h1>Журнал действий</h1><p>История изменений: кто, когда и с какого устройства.</p></div></div><section className="panel stock-panel"><div className="toolbar"><div className="search"><Search size={16}/><input type="search" value={term} maxLength={200} onChange={e=>search(e.target.value)} placeholder="Поиск по журналу"/></div><span className="muted">Показано · {rows.length}</span></div><div className="table-wrap"><table><thead><tr><th>ВРЕМЯ</th><th>ПОЛЬЗОВАТЕЛЬ</th><th>УСТРОЙСТВО</th><th>ДЕЙСТВИЕ</th><th>ОБЪЕКТ</th><th>ДЕТАЛИ</th></tr></thead><tbody>{rows.map(x=><tr key={x.id}><td>{formatDate(x.created_at)}</td><td><b>{x.actor}</b></td><td className="mono">{x.device}</td><td>{x.action}</td><td>{x.entity} #{x.entity_id}</td><td>{x.details}</td></tr>)}{!rows.length&&<tr><td colSpan={6} className="empty">{loading?'Загрузка…':error||'Нет совпадений'}</td></tr>}</tbody></table></div>{error&&rows.length>0&&<div className="form-message">{error}</div>}{more&&<div className="toolbar"><button className="filter" disabled={loading} onClick={loadMore}>{loading?'Загрузка…':'Загрузить ещё'}</button></div>}</section></>
}


type LocationStockRow={product_id:number;product:string;sku:string;location_id:number;location:string;quantity:number}
function WarehousePage({revision,token,locations,onRefresh,canDelete,products,go}:{products:Product[];go:(name:string)=>void;canDelete:boolean;revision:number;token:string;locations:Location[];onRefresh:()=>Promise<void>}){
 const [loaded,setLoaded]=useState(false)
 const [rows,setRows]=useState<LocationStockRow[]>([]),[error,setError]=useState(''),[form,setForm]=useState({warehouse:'Основной склад',rack:'',shelf:'',bin:''})
 const [warehouseToDelete,setWarehouseToDelete]=useState('')
 const options=(key:'warehouse'|'rack'|'shelf'|'bin')=>Array.from(new Set(locations.filter(l=>
   (key==='warehouse'||l.warehouse===form.warehouse)&&
   (key==='warehouse'||key==='rack'||l.rack===form.rack)&&
   (key!=='bin'||l.shelf===form.shelf)
 ).map(l=>l[key]).filter((v):v is string=>Boolean(v)))).sort((a,b)=>a.localeCompare(b,'ru'))
 const load=()=>fetch('/api/stock/by-location',{headers:{Authorization:`Bearer ${token}`}}).then(async r=>{if(!r.ok)throw new Error('Не удалось загрузить складские остатки');setRows(await r.json());setLoaded(true)}).catch(e=>{setLoaded(false);setError(e.message)})
 useEffect(()=>{load()},[token,revision])
 async function addLocation(e:React.FormEvent){e.preventDefault();setError('');try{const r=await fetch('/api/locations',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()},body:JSON.stringify(form)});const d=await r.json();if(!r.ok)throw new Error(d.detail||'Не удалось создать ячейку');setForm({...form,rack:'',shelf:'',bin:''});await Promise.all([load(),onRefresh()])}catch(e){setError(e instanceof Error?e.message:'Ошибка')}}
 return <><div className="welcome"><div><div className="eyebrow">СКЛАД · СТЕЛЛАЖ · ПОЛКА · ЯЧЕЙКА</div><h1>Адресное хранение</h1><p>Структура мест хранения и количество товара по каждой ячейке.</p></div></div>{loaded&&<StorageMap stock={rows} products={products} places={locations} go={go}/>}<div className="grid address-grid"><section className="panel address-edit" style={{padding:18}}><div className="panel-head"><div><h2>Создать адрес хранения</h2><p>Код сформируется автоматически из заполненных уровней.</p></div></div><form className="count-form" onSubmit={addLocation}><datalist id="warehouses-list">{options("warehouse").map(v=><option key={v} value={v}/>)}</datalist><datalist id="racks-list">{options("rack").map(v=><option key={v} value={v}/>)}</datalist><datalist id="shelves-list">{options("shelf").map(v=><option key={v} value={v}/>)}</datalist><datalist id="bins-list">{options("bin").map(v=><option key={v} value={v}/>)}</datalist><label>Склад<input required list="warehouses-list" placeholder="Например: Основной склад" value={form.warehouse} onChange={e=>setForm({...form,warehouse:e.target.value})}/></label><div className="dialog-row"><label>Стеллаж<input list="racks-list" placeholder="Например: А" value={form.rack} onChange={e=>setForm({...form,rack:e.target.value})}/></label><label>Полка<input list="shelves-list" placeholder="Например: 2" value={form.shelf} onChange={e=>setForm({...form,shelf:e.target.value})}/></label></div><label>Ячейка<input list="bins-list" placeholder="Например: 05" value={form.bin} onChange={e=>setForm({...form,bin:e.target.value})}/></label>{error&&<div className="form-message">{error}</div>}<button className="primary">Добавить адрес</button></form></section><section className="panel" style={{padding:18}}><div className="panel-head"><div><h2>Места хранения</h2><p>{locations.length} адресов · иерархия хранения</p>{canDelete&&<label>Архивировать склад<select value={warehouseToDelete} onChange={e=>setWarehouseToDelete(e.target.value)}><option value="">Выберите склад</option>{options("warehouse").map(v=><option key={v} value={v}>{v}</option>)}</select><button type="button" className="filter" disabled={!warehouseToDelete} onClick={()=>deleteRecord(token,`/api/warehouses?name=${encodeURIComponent(warehouseToDelete)}`,`склад «${warehouseToDelete}» со всеми адресами`,async()=>{setWarehouseToDelete("");await Promise.all([load(),onRefresh()])})}>В архив склад</button></label>}</div></div><div className="table-wrap"><table><thead><tr><th>АДРЕС</th><th>СКЛАД</th><th>СТЕЛЛАЖ</th><th>ПОЛКА</th><th>ЯЧЕЙКА</th>{canDelete&&<th></th>}</tr></thead><tbody>{locations.map(l=><tr key={l.id}><td className="mono"><b>{l.code}</b></td><td>{l.warehouse}</td><td>{l.rack||'—'}</td><td>{l.shelf||'—'}</td><td>{l.bin||'—'}</td>{canDelete&&<td><button className="filter" onClick={()=>deleteRecord(token,`/api/locations/${l.id}`,`адрес «${l.code}»`,async()=>{await Promise.all([load(),onRefresh()])})}>В архив</button></td>}</tr>)}</tbody></table></div></section></div><section className="panel stock-panel" style={{marginTop:16}}><div className="panel-head"><div><h2>Остаток по адресам</h2><p>Фактические количества в ячейках</p></div></div><div className="table-wrap"><table><thead><tr><th>ТОВАР</th><th>АРТИКУЛ</th><th>АДРЕС</th><th>КОЛИЧЕСТВО</th></tr></thead><tbody>{rows.map((r,i)=><tr key={`${r.product_id}-${r.location_id}-${i}`}><td>{r.product}</td><td className="mono">{r.sku}</td><td>{r.location}</td><td><b>{r.quantity}</b></td></tr>)}{!rows.length&&<tr><td colSpan={4} className="empty">Нет распределенных запасов</td></tr>}</tbody></table></div></section></>
}

function Metric({title,value,note,icon:Icon,tone}:{title:string,value:string,note:string,icon:typeof Package,tone:string}){
  return <div className="metric">
    <div className={'metric-icon '+tone}><Icon size={20}/></div>
    <div className="metric-title">{title}</div>
    <div className="metric-value">{value}</div>
    <div className="metric-note">{note}</div>
  </div>
}

function ReportsPage({revision,token}:{revision:number;token:string}){
 const [items,setItems]=useState<any[]>([]),[totals,setTotals]=useState<Record<string,string>>({}),[error,setError]=useState(''),[dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState(''),[turnover,setTurnover]=useState<any[]>([])
 useEffect(()=>{fetch('/api/reports/stock',{headers:{Authorization:`Bearer ${token}`}}).then(async r=>{if(!r.ok)throw new Error('Не удалось сформировать отчет');const d=await r.json();setItems(d.items);setTotals(d.totals)}).catch(e=>setError(e.message))},[token,revision])
 const [periodError,setPeriodError]=useState('')
 useEffect(()=>{
   setTurnover([]);setPeriodError('')
   if(dateFrom&&dateTo&&dateFrom>dateTo){setPeriodError('Дата начала позже даты окончания');return}
   const controller=new AbortController()
   const q=new URLSearchParams()
   if(dateFrom)q.set('date_from',dateFrom)
   if(dateTo)q.set('date_to',dateTo)
   fetch(`/api/reports/turnover?${q}`,{headers:{Authorization:`Bearer ${token}`},signal:controller.signal})
     .then(async r=>{if(!r.ok)throw new Error('Не удалось сформировать оборотно-сальдовый отчет')
       const data=await r.json()
       if(!controller.signal.aborted)setTurnover(data.items)})
     .catch(e=>{if(!controller.signal.aborted)setPeriodError(e.message)})
   return ()=>controller.abort()
 },[token,dateFrom,dateTo,revision])
 async function downloadTurnover(){const q=new URLSearchParams();if(dateFrom)q.set('date_from',dateFrom);if(dateTo)q.set('date_to',dateTo);try{const r=await fetch(`/api/reports/turnover.csv?${q}`,{headers:{Authorization:`Bearer ${token}`}});if(!r.ok)throw new Error('Не удалось скачать оборотно-сальдовый отчет');const url=URL.createObjectURL(await r.blob()),a=document.createElement('a');a.href=url;a.download='nexora-turnover.csv';a.click();URL.revokeObjectURL(url)}catch(e){setError(e instanceof Error?e.message:'Ошибка')}}
 async function download(ext:string){try{const r=await fetch(`/api/reports/stock.${ext}`,{headers:{Authorization:`Bearer ${token}`}});if(!r.ok)throw new Error('Не удалось скачать файл');const blob=await r.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`nexora-stock.${ext}`;a.click();URL.revokeObjectURL(url)}catch(e){setError(e instanceof Error?e.message:'Ошибка')}}
 return <><div className="welcome"><div><div className="eyebrow">ОСТАТКИ И СТОИМОСТЬ ЗАПАСОВ</div><h1>Отчеты</h1><p>Сводка с выгрузкой в Excel, CSV и PDF.</p></div><div className="report-actions"><button className="filter" onClick={()=>download('csv')}>Остатки CSV</button><button className="filter" disabled={!!periodError} onClick={downloadTurnover}>ОСВ CSV</button><button className="filter" onClick={()=>download('xlsx')}>Excel</button><button className="primary" onClick={()=>download('pdf')}>Экспорт PDF</button></div></div>{error&&<div className="form-message">{error}</div>}<section className="metrics"><Metric title="Стоимость запасов" value={`${Number(totals.stock_cost||0).toLocaleString('ru-RU')} ₽`} note="Средняя себестоимость" icon={ChartNoAxesCombined} tone="purple"/><Metric title="Потенциальная выручка" value={`${Number(totals.potential_revenue||0).toLocaleString('ru-RU')} ₽`} note="По ценам продажи" icon={ChartNoAxesCombined} tone="blue"/><Metric title="Валовая прибыль" value={`${Number(totals.potential_gross_profit||0).toLocaleString('ru-RU')} ₽`} note="До расходов" icon={Activity} tone="green"/><Metric title="Позиций" value={String(items.length)} note="В каталоге" icon={Package} tone="amber"/></section><section className="panel stock-panel"><div className="table-wrap"><table><thead><tr><th>АРТИКУЛ</th><th>ТОВАР</th><th>КАТЕГОРИЯ</th><th>ОСТАТОК</th><th>СТОИМОСТЬ</th></tr></thead><tbody>{items.map(x=><tr key={x.sku}><td className="mono">{x.sku}</td><td><b>{x.name}</b></td><td>{x.category}</td><td>{x.quantity} {x.unit}</td><td>{Number(x.stock_cost).toLocaleString('ru-RU')} ₽</td></tr>)}</tbody></table></div></section><section className="panel stock-panel" style={{marginTop:16}}><div className="panel-head"><div><h2>Оборотно-сальдовая ведомость</h2>{periodError&&<div role="alert" className="form-message">{periodError}</div>}<p>Движение и остатки за выбранный период</p></div><div className="report-actions"><label>С даты<input type="date" max={dateTo} value={dateFrom} onChange={e=>setDateFrom(e.target.value)}/></label><label>По дату<input type="date" min={dateFrom} value={dateTo} onChange={e=>setDateTo(e.target.value)}/></label></div></div><div className="table-wrap"><table><thead><tr><th>АРТИКУЛ</th><th>ТОВАР</th><th>НАЧАЛЬНЫЙ ОСТАТОК</th><th>ПРИХОД</th><th>РАСХОД</th><th>КОНЕЧНЫЙ ОСТАТОК</th></tr></thead><tbody>{turnover.map(x=><tr key={x.product_id}><td className="mono">{x.sku}</td><td>{x.name}</td><td>{x.opening} {x.unit}</td><td className="positive">{x.incoming}</td><td className="negative">{x.outgoing}</td><td><b>{x.closing} {x.unit}</b></td></tr>)}</tbody></table></div></section></>
}

type ReservationRow={id:number;product_id:number;product:string;sku:string;order_reference:string;quantity:number;status:string;created_at:string;is_production?:boolean}
function ReservationsPage({revision,token,products,onRefresh}:{revision:number;token:string;products:Product[];onRefresh:()=>Promise<void>}){
 const [rows,setRows]=useState<ReservationRow[]>([]),[pid,setPid]=useState(''),[qty,setQty]=useState(''),[reference,setReference]=useState(''),[error,setError]=useState('')
 const load=()=>fetch('/api/reservations',{headers:{Authorization:`Bearer ${token}`}}).then(async r=>{if(!r.ok)throw new Error('Не удалось загрузить резервы');setRows(await r.json())}).catch(e=>setError(e.message))
 useEffect(()=>{load()},[token,revision])
 async function create(e:React.FormEvent){e.preventDefault();setError('');try{const r=await fetch('/api/reservations',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()},body:JSON.stringify({product_id:Number(pid),quantity:Number(qty),order_reference:reference})});const d=await r.json();if(!r.ok)throw new Error(d.detail||'Не удалось создать резерв');setPid('');setQty('');setReference('');await Promise.all([load(),onRefresh()])}catch(e){setError(e instanceof Error?e.message:'Ошибка')}}
 async function release(id:number){const r=await fetch(`/api/reservations/${id}/release`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'X-Device-ID':localDeviceId()}});if(!r.ok){const d=await r.json();setError(d.detail||'Не удалось снять резерв');return}await Promise.all([load(),onRefresh()])}
 return <><div className="welcome"><div><div className="eyebrow">РЕЗЕРВИРОВАНИЕ ТОВАРА</div><h1>Резервы заказов</h1><p>Зафиксируйте свободный товар за заказом клиента.</p></div></div><div className="grid"><section className="panel" style={{padding:18}}><div className="panel-head"><div><h2>Новый резерв</h2><p>Зарезервированный товар недоступен для повторной продажи.</p></div></div><form className="count-form" onSubmit={create}><label>Товар<select required value={pid} onChange={e=>setPid(e.target.value)}><option value="">Выберите товар</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · доступно {Number((p.quantity-rows.filter(r=>r.product_id===p.id&&r.status==='active').reduce((n,r)=>n+Number(r.quantity),0)).toFixed(3))}</option>)}</select></label><label>Заказ клиента<input required value={reference} onChange={e=>setReference(e.target.value)}/></label><label>Количество<input placeholder="Например: 5" required min="0.001" step="0.001" type="number" value={qty} onChange={e=>setQty(e.target.value)}/></label>{error&&<div className="form-message">{error}</div>}<button className="primary">Зарезервировать</button></form></section><section className="panel stock-panel"><div className="table-wrap"><table><thead><tr><th>ЗАКАЗ</th><th>ТОВАР</th><th>АРТИКУЛ</th><th>КОЛИЧЕСТВО</th><th>СТАТУС</th><th></th></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{r.order_reference}</td><td>{r.product}</td><td className="mono">{r.sku}</td><td>{r.quantity}</td><td>{r.status==='active'?'Активен':r.status==='fulfilled'?'Исполнен':'Снят'}</td><td>{r.status==='active'&&!r.is_production&&<button className="filter" onClick={()=>release(r.id)}>Освободить</button>}</td></tr>)}</tbody></table></div></section></div></>
}


function LoginScreen({onAuthenticated}:{onAuthenticated:(token:string)=>void}){
 const [reveal,show]=useState(false)
 const [setup,setSetup]=useState(false),[username,setUsername]=useState(''),[password,setPassword]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 useEffect(()=>{fetch('/api/auth/setup-status').then(r=>r.json()).then(d=>setSetup(Boolean(d.setup_required))).catch(()=>setError('Не удалось подключиться к серверу'))},[])
 async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');try{if(setup){const created=await fetch('/api/auth/setup',{method:'POST',headers:{'Content-Type':'application/json','X-Device-ID':localDeviceId()},body:JSON.stringify({username,password})});const result=await created.json();if(!created.ok)throw new Error(typeof result.detail==='string'?result.detail:'Проверьте логин и пароль')}const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Device-ID':localDeviceId()},body:JSON.stringify({username,password})});const data=await response.json();if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:'Проверьте логин и пароль');onAuthenticated(data.access_token)}catch(e){setError(e instanceof Error?e.message:'Ошибка соединения')}finally{setBusy(false)}}
 return <div className="signin"><form className="dialog" onSubmit={submit}><Brand/><h2>{setup?'Первый запуск NEXORA':'Вход в NEXORA'}</h2><p>{setup?'Создайте учетную запись администратора.':'Введите данные учетной записи.'}</p><label>Логин<input autoFocus required minLength={3} maxLength={80} autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)}/></label><label>Пароль<div className="secret"><input required minLength={setup?12:1} type={reveal?'text':'password'} autoComplete={setup?'new-password':'current-password'} value={password} onChange={e=>setPassword(e.target.value)}/><button type="button" className="icon-btn" aria-label={reveal?'Скрыть пароль':'Показать пароль'} onClick={()=>show(!reveal)}>{reveal?<EyeOff size={17}/>:<Eye size={17}/>}</button></div>{setup&&<small>Минимум 12 символов</small>}</label>{error&&<div className="form-message">{error}</div>}<button className="primary" disabled={busy}>{busy?'Подождите…':setup?'Создать администратора':'Войти'}</button></form></div>
}
