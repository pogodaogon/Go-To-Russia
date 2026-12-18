import {Activity} from './VisualCharts'
import {LiquidOverview} from './StockVisuals'
import { useEffect, useRef, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight, ArrowRight, Bell, Boxes, CalendarDays, CheckCircle2, ChevronDown, CircleAlert, ClipboardList, Clock3, Layers3, Menu, Package, PanelLeft, Plus, Search, Wallet, Warehouse, X } from 'lucide-react'
import type { Product, MovementRow, ExpiryBatch } from './ui'

type Link = {label:string,run:()=>void,detail?:string}
type Alerts = {critical:Product[],batches:ExpiryBatch[],find:(sku:string)=>void}
type Desk = Alerts & {
  products:Product[],moves:MovementRow[],stockValue:number,finance:boolean,
  locations:number, warehouse:boolean, ship:boolean, go:(label:string)=>void,
  open:(kind:string)=>void, notify:()=>void, online:boolean
}
const kinds:Record<string,string>={production_output:'Выпуск',production_transfer:'Передача в цех',production_return:'Возврат из цеха',receipt:'Приёмка',shipment:'Отгрузка',writeoff:'Списание',transfer:'Перемещение',adjustment:'Пересчёт',opening:'Начальный остаток',supplier_return:'Возврат поставщику',customer_return:'Возврат покупателя',reversal:'Сторно'}
const day=(d:Date)=>d.toLocaleDateString('sv-SE')
const instant=(value:string)=>new Date(/[Z+]|-\d\d:\d\d$/.test(value)?value:value+'Z')

export function Brand(){
  return <div className="brand"><div className="brand-mark"><Layers3 size={23}/></div><b>NEXORA</b></div>
}

function Warnings({critical,batches,find,limit}:Alerts & {limit?:number}){
  const rows=[
    ...batches.map(b=>({sku:b.sku,name:b.product,urgent:!!b.expires_at&&b.expires_at<day(new Date()),
      note:'Партия '+b.batch_number+' · '+b.expires_at?.split('-').reverse().join('.'),Icon:Clock3})),
    ...critical.map(p=>({sku:p.sku,name:p.name,urgent:Number(p.quantity)===0,
      note:'Остаток '+p.quantity+' '+p.unit+' · минимум '+p.minimum_quantity,Icon:CircleAlert})),
  ].sort((a,b)=>Number(b.urgent)-Number(a.urgent))
  if(!rows.length)return <div className="calm"><CheckCircle2 size={26}/>Нет предупреждений</div>
  return <div>{rows.slice(0,limit).map(({sku,name,urgent,note,Icon},i)=>
    <button className="warning-line" key={i} onClick={()=>find(sku)}>
      <span className={'tile '+(urgent?'rose':'amber')}><Icon size={18}/></span>
      <span><b>{name}</b><small>{urgent&&Icon===Clock3?'Истёк срок · ':''}{note}</small></span><ArrowRight size={15}/>
    </button>)}</div>
}

export function Header({links,products,critical,batches,find,mobile,collapse,online,show,setShow,profile,initials}:Alerts & {
  links:Link[],products:Product[],mobile:()=>void,collapse:()=>void,online:boolean,show:string,
  setShow:(s:string)=>void,profile:()=>void,initials:string
}){
  const [text,setText]=useState('')
  const [index,highlight]=useState(0)
  const term=text.trim().toLowerCase()
  const matches:Link[]=products.filter(p=>[p.name,p.sku,p.barcode].some(v=>v?.toLowerCase().includes(term)))
    .sort((a,b)=>Number(b.barcode===term)-Number(a.barcode===term)).slice(0,10)
    .map(p=>({label:p.name,detail:p.sku+' · '+p.quantity+' '+p.unit,run:()=>find(p.sku)}))
  const options=[...links.filter(l=>l.label.toLowerCase().includes(term)),...matches]
  useEffect(()=>{setText('');highlight(0)},[show])
  useEffect(()=>{document.getElementById('option-'+index)?.scrollIntoView({block:'nearest'})},[index])
  const count=critical.length+batches.length
  return <>
    <header className="topbar">
      <button className="icon-btn wide-menu" aria-label="Свернуть или развернуть меню" onClick={collapse}><PanelLeft size={19}/></button>
      <button className="icon-btn narrow-menu" aria-label="Открыть меню" onClick={mobile}><Menu size={21}/></button>
      <button className="finder" onClick={()=>setShow('search')}><Search size={17}/><span>Поиск товаров и разделов</span><kbd>Ctrl K</kbd></button>
      <span className={'network '+(online?'connected':'')}>{online?'На связи':'Нет связи'}</span>
      <button className="icon-btn alarm" aria-label={'Уведомления · '+count} onClick={()=>setShow('alerts')}><Bell size={20}/>{count>0&&<i/>}</button>
      <button className="profile-dot" aria-label="Мой профиль" onClick={profile}>{initials}</button>
    </header>
    {show&&<div className="overlay palette" onClick={e=>{if(e.target===e.currentTarget)setShow('')}}>
      <section role="dialog" aria-modal="true" aria-label={show==='alerts'?'Уведомления':'Поиск'} className="dialog">
        <header><h2>{show==='alerts'?'Уведомления · '+count:'Быстрый переход'}</h2>
          <button autoFocus={show==='alerts'} className="icon-btn" aria-label="Закрыть" onClick={()=>setShow('')}><X size={18}/></button></header>
        {show==='alerts'?<Warnings {...{critical,batches,find}}/>:<>
          <input autoFocus placeholder="Название, артикул, штрихкод или раздел" value={text}
            onChange={e=>{setText(e.target.value);highlight(0)}} onKeyDown={e=>{
              if(e.key==='Enter')options[index]?.run()
              if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                e.preventDefault()
                highlight(i=>Math.max(0,Math.min(options.length-1,i+(e.key==='ArrowDown'?1:-1))))
              }
            }}/>
          <div className="choices">{options.map((l,i)=><button id={'option-'+i} key={i} className={index===i?'chosen':''} onClick={l.run}>
            {l.detail?<Package size={16}/>:<ArrowRight size={16}/>}{l.label}<small>{l.detail}</small>
          </button>)}
          {!options.length&&<p>Совпадений нет</p>}</div>
        </>}
      </section>
    </div>}
  </>
}

export function Overview(props:Desk){
  const {products,moves,finance,stockValue,locations,go,ship,warehouse,open,critical,batches,online}=props
  const [expanded,toggle]=useState(false)
  const anchor=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    function close(e:Event){if(!anchor.current?.contains(e.target as Node))toggle(false)}
    function escape(e:KeyboardEvent){if(e.key==='Escape')toggle(false)}
    document.addEventListener('pointerdown',close)
    document.addEventListener('keydown',escape)
    return ()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',escape)}
  },[])
  const ops=warehouse?['receipt','shipment','transfer','writeoff']:['shipment']
  const total=critical.length+batches.length
  const cards=[
    {title:'Товары',value:products.length,Icon:Boxes,tone:'purple',link:'Товары'},
    ...(finance?[{title:'Стоимость запасов',value:stockValue.toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽',Icon:Wallet,tone:'mint',link:'Аналитика'}]:[]),
    {title:'Низкий остаток',value:critical.length,Icon:CircleAlert,tone:'amber',link:''},
    {title:'Адреса хранения',value:locations,Icon:Warehouse,tone:'blue',link:'Склад'}
  ]
  return <div className="overview">
    <div className="welcome"><div><h1>Обзор склада</h1><p><CalendarDays size={15}/>{new Date().toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long',year:'numeric'})}</p></div>
      {ship&&<div className="op-menu" ref={anchor}>
        <button className="primary" aria-expanded={expanded} onClick={()=>toggle(!expanded)}><Plus size={18}/>Новая операция<ChevronDown size={16}/></button>
        {expanded&&<div className="panel">{ops.map(k=><button key={k} onClick={()=>{toggle(false);open(k)}}>{kinds[k]}</button>)}
          <button onClick={()=>go('Документы')}>Документы</button></div>}
      </div>}
    </div>
    {!online&&<p role="alert" className="offline">Нет связи с сервером. Показаны последние загруженные данные.</p>}
    <div className="desk-cards">{cards.map(({title,value,Icon,tone,link})=><button className="panel" key={title} onClick={()=>link?go(link):props.notify()}>
      <span className={'tile '+tone}><Icon size={20}/></span><span>{title}</span><strong>{online||products.length?value:'—'}</strong>
    </button>)}</div>
    <LiquidOverview products={products} go={go}/>
    <div className="desk-grid">
      <Activity moves={moves}/>
      <section className="panel warnings">
        <div className="block-title"><h2>Требуют внимания</h2><button className="link" onClick={props.notify}>Все · {total}</button></div>
        {online||total?<Warnings {...props} limit={4}/>:<p>Ожидание данных</p>}
        <small>Минимальный остаток и сроки в ближайшие 30 дней</small>
      </section>
    </div>
    <section className="panel latest">
      <div className="block-title"><h2>Последние операции</h2><button className="link" onClick={()=>go('Перемещения')}>Весь журнал <ArrowRight size={15}/></button></div>
      {moves.length?<div className="table-wrap"><table><thead><tr><th>Операция</th><th>Товар</th><th>Документ</th><th>Количество</th><th>Дата и время</th></tr></thead>
        <tbody>{moves.slice(0,6).map(m=>{
          const sign=Math.sign(m.quantity_delta)
          const Icon=sign>0?ArrowDownLeft:sign<0?ArrowUpRight:ArrowLeftRight
          return <tr key={m.id}><td><span className={'move-label '+(sign>0?'mint':sign<0?'amber':'purple')}><Icon size={15}/>{kinds[m.kind]||m.kind}</span></td>
            <td><b>{m.product}</b></td><td>{m.reference||'—'}</td>
            <td>{sign>0?'+':sign<0?'−':''}{m.quantity} {products.find(p=>p.sku===m.sku)?.unit}</td>
            <td>{instant(m.created_at).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'})}</td></tr>
        })}</tbody></table></div>:<div className="calm"><ClipboardList/>Операций пока нет</div>}
    </section>
  </div>
}
