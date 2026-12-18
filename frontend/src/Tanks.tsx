import {TankCharts,LiquidBalance} from './TankCharts'
import {MovementChart} from './StockVisuals'
import {TankForecast,type ForecastProps} from './TankForecast'
import {useEffect,useRef,useState} from 'react'
import {colors,tankScene} from './tankScene'
import type {Product,Counterparty,MovementRow} from './ui'
import {stamp,actions} from './timeline'
import './tanks.css'

const skus=['NX-ALK','NX-ACID','NX-WATER']
const names=['Щёлочь','Кислота','Вода']
const fmt=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:3})
const sites:Record<string,string>={'0268008010':'https://www.soda.ru/ru/pages/detail/contacts/','1657119212':'https://himtorg.net/'}
type Order={id:number,status:string,completed_at:string,output_name:string,materials:{product_id:number,consumed_quantity:number}[]}
type Props=ForecastProps & {products:Product[],moves:MovementRow[],parties:Counterparty[],token:string,warehouse:boolean,
  online:boolean,go:(page:string)=>void,open:(kind:string,product:string)=>void,refresh:()=>Promise<void>}

export default function Tanks(props:Props){
  const {products,moves,parties,token,warehouse,online,go,open,refresh}=props
  const [demo,setDemo]=useState(false)
  const [orders,setOrders]=useState<Order[]|null>(null),[failed,fail]=useState(false)
  const [cursor,seek]=useState<number|null>(null),[playing,play]=useState(false)
  const [period,days]=useState(30),[unsupported,error]=useState(false)
  const canvas=useRef<HTMLCanvasElement>(null)
  const scene=useRef<ReturnType<typeof tankScene>|null>(null)
  useEffect(()=>{
    if(!warehouse||!online)return
    const ctrl=new AbortController()
    fetch('/api/production/orders',{headers:{Authorization:'Bearer '+token},signal:ctrl.signal})
      .then(async r=>{if(!r.ok)throw Error();const data=await r.json();if(!ctrl.signal.aborted){setOrders(data);fail(false)}})
      .catch(()=>{if(!ctrl.signal.aborted){fail(true);setOrders(null)}})
    return ()=>ctrl.abort()
  },[token,warehouse,moves,online])
  const items=skus.map(s=>products.find(p=>p.sku===s&&p.unit==='л'))
  const example:MovementRow[]=[900,620,1200,-130,-280,-440].map((n,i)=>({
    id:i+1,sku:skus[i%3],product:names[i%3],quantity:Math.abs(n),quantity_delta:n,
    kind:n>0?'receipt':'shipment',reference:'DEMO-'+(i+1),note:'Учебный пример',
    created_at:new Date(Date.UTC(2026,11,17,6+i)).toISOString()
  }))
  const history=demo?example:moves.filter(m=>items.some(p=>p?.sku===m.sku)&&Number(m.quantity_delta)!==0).sort((a,b)=>a.id-b.id)
  const end=history.length,pos=Math.min(cursor??end,end)
  const event=history[pos-1]
  const levels=demo?[770,340,760]:items.map(p=>p?.quantity||0)
  let peak=Math.max(0,...levels)
  const values=[...levels]
  for(let n=end-1;n>=0;n--){
    const m=history[n],i=skus.indexOf(m.sku)
    levels[i]=Math.round((levels[i]-Number(m.quantity_delta))*1000)/1000
    peak=Math.max(peak,levels[i])
    if(n>=pos)values[i]=levels[i]
  }
  useEffect(()=>{
    try{scene.current=tankScene(canvas.current!)}catch{error(true)}
    return ()=>scene.current?.dispose()
  },[])
  useEffect(()=>{
    scene.current?.update(values.map(v=>Math.max(0,v)/(peak||1)),matchMedia('(prefers-reduced-motion: reduce)').matches?0:900)
  },[values.join(','),peak])
  useEffect(()=>{
    if(!playing)return
    const timer=setTimeout(()=>{if(pos>=end)play(false);else seek(pos+1)},1450)
    return ()=>clearTimeout(timer)
  },[playing,pos,end])
  const since=Date.now()-period*86400000
  const recent=(d:string)=>!period||stamp(d).getTime()>=since
  const periodMoves=history.filter(m=>recent(m.created_at))
  const completed=(orders||[]).filter(o=>o.status==='completed'&&recent(o.completed_at)&&o.materials.some(m=>items.some(p=>p?.id===m.product_id)))
  const report=completed.map(o=>({order:o,litres:items.map(p=>o.materials.reduce((n,m)=>n+(m.product_id===p?.id?Number(m.consumed_quantity):0),0))}))
  const used=items.map((_,i)=>report.reduce((n,r)=>n+r.litres[i],0))
  const total=used.reduce((a,b)=>a+b,0)
  const suppliers=parties.filter(p=>p.kind==='supplier'||p.kind==='both').sort((a,b)=>Number(!!sites[b.inn])-Number(!!sites[a.inn]))
  function jump(n:number|null){play(false);seek(n)}
  return <div className="tanks">
    <div className="welcome"><div><div className="eyebrow">NEXORA VISION</div><h1>Цистерны</h1>
      <p>Суммарные остатки по всем складам · литры</p></div>
      <button className="filter" onClick={()=>go('3D-склад')}>К стеллажам</button>
      <button className="filter" onClick={()=>{jump(demo?null:0);play(!demo);setDemo(!demo)}}>{demo?'Вернуться к данным':'Показать пример'}</button>
      <button className="filter" onClick={refresh}>Обновить</button></div>
    {!online&&<p role="alert">Нет связи. Показаны последние загруженные данные.</p>}
    <section className="panel">
      {demo&&<p role="status">Учебные объёмы · движения не записываются</p>}
      <div className="tank-controls">
        <button className="filter" disabled={!end} onClick={()=>{if(!playing&&pos===end)seek(Math.max(0,end-20));play(!playing)}}>{playing?'Пауза':'▶ Движение'}</button>
        <input aria-label="История цистерн" type="range" min={0} max={end} value={pos} disabled={!end} onChange={e=>jump(+e.target.value)}/>
        {pos} / {end}<button className="filter" onClick={()=>jump(null)}>Сейчас</button>
      </div>
      <p>{cursor===null?'Текущие остатки':event?'Архив · '+stamp(event.created_at).toLocaleString('ru-RU')+' · '+event.product+' · '+(actions[event.kind]||event.kind)+' · '+fmt(Number(event.quantity_delta))+' л · '+(event.counterparty||event.note||event.reference):'До первого движения'}</p>
      {unsupported&&<p>Для 3D нужен WebGL 2. Остатки доступны ниже.</p>}
      <canvas ref={canvas} aria-label="Цистерны с индикаторами уровня"/>
      <div className="tank-grid">{items.map((p,i)=><div key={i} style={{borderTop:'3px solid '+colors[i]}}>
        <b>{p?.name||names[i]}</b><h2>{!demo&&!p?'Нет привязки':values[i]<0?'Нужна сверка':fmt(values[i])+' л'}</h2>
        <small>{skus[i]}</small>
        {!demo&&warehouse&&p&&cursor===null&&online&&<div className="tank-controls">
          <button className="filter" onClick={()=>open('receipt',String(p.id))}>Приёмка</button>
          <button className="filter" onClick={()=>open('shipment',String(p.id))}>Отгрузка</button>
        </div>}
      </div>)}</div>
      <TankCharts history={history} pos={pos} jump={jump} initial={levels} values={values} names={names} skus={skus}/>
      <MovementChart history={history} pos={pos} jump={jump}/>
      <p>{peak?'Шкала до исторического максимума '+fmt(peak)+' л. Это не паспортная вместимость.':'Цистерны пусты. После первой приёмки появится анимация движения.'} Цвета условные.</p>
    </section>
    {!demo&&<><TankForecast {...props}/><section className="panel">
      <div className="tank-controls"><h2>Баланс и расход</h2><select aria-label="Период отчёта" value={period} onChange={e=>days(+e.target.value)}>
        <option value="7">7 дней</option><option value="30">30 дней</option><option value="90">90 дней</option><option value="0">Всё время</option></select></div>
      <p>Отчёт за выбранный период до текущего момента. В расход производства входят только завершённые задания. Доли рассчитаны от суммарного расхода этих трёх материалов и не являются рецептурой.</p>
      <div className="tank-grid">{items.map((p,i)=>{
        const list=periodMoves.filter(m=>m.sku===p?.sku)
        const sum=(sign:number)=>list.reduce((v,m)=>v+Math.max(0,Number(m.quantity_delta)*sign),0)
        return <div key={i}><b>{names[i]}</b><p>Поступило +{fmt(sum(1))} л<br/>Выбыло −{fmt(sum(-1))} л</p>
          {warehouse&&orders&&<><b>Израсходовано {fmt(used[i])} л</b><p>{total?fmt(used[i]*100/total)+' %':'Доля не определена'}</p>
          <meter min={0} max={total||1} value={used[i]}/></>}
        </div>
      })}</div>
      {!warehouse?<p>Производственные данные доступны сотрудникам склада и руководителям.</p>:failed?<p role="alert">Не удалось загрузить задания</p>:!orders?<p>Загрузка…</p>:!report.length?<p>Нет завершённых заданий по этим материалам.</p>:report.map(({order,litres})=>
        <details key={order.id}><summary>Задание №{order.id} · {order.output_name} · {stamp(order.completed_at).toLocaleDateString('ru-RU')}</summary>
          {litres.map((n,i)=><p key={i}>{names[i]} · {fmt(n)} л</p>)}</details>)}
      <LiquidBalance moves={periodMoves} names={names} skus={skus}/>
      <h3>Причины движения · {periodMoves.length}</h3>
      <div className="tank-log">{periodMoves.slice().reverse().map(m=><div key={m.id}>
        <b>{m.product} · {Number(m.quantity_delta)>0?'+':''}{fmt(Number(m.quantity_delta))} л</b> · {actions[m.kind]||m.kind}
        <p>{[stamp(m.created_at).toLocaleString('ru-RU'),m.reference,m.counterparty,m.note,m.actor].filter(Boolean).join(' · ')}</p>
      </div>)}</div>
    </section>
    <section className="panel"><div className="tank-controls"><h2>Поставщики</h2><button className="filter" onClick={()=>go('Контрагенты')}>Все контрагенты</button></div>
      {suppliers.map(s=>{
        const receipts=history.filter(m=>m.counterparty_id===s.id&&m.kind==='receipt').reverse()
        return <details key={s.id}><summary>{s.name} · приёмок по цистернам за всё время: {receipts.length}</summary>
          <p>ИНН {s.inn||'—'} · КПП {s.kpp||'—'}</p><p>{s.address||'Адрес не указан'}</p>
          <p>{s.phone||'Телефон не указан'} · {s.email||'Почта не указана'}</p><p>{s.notes}</p>
          {sites[s.inn]&&<a href={sites[s.inn]} target="_blank" rel="noreferrer">Официальный сайт ↗</a>}
          {receipts.map(m=><p key={m.id}>{stamp(m.created_at).toLocaleString('ru-RU')} · {m.product} · {fmt(Number(m.quantity))} л · {m.reference} {m.batch_number} {m.purchase_price!=null?' · '+m.purchase_price+' ₽/л':''}</p>)}
        </details>
      })}
    </section></>}
  </div>
}
