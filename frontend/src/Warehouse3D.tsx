import {RackMap} from './RackMap'
import {rewind,stamp,actions,type EventRow} from "./timeline"
import {useEffect,useRef,useState} from 'react'
import {Box, Minus, Plus, RotateCcw, Scan, Search, RefreshCw} from 'lucide-react'
import {warehouseScene, colors, type Slot} from './warehouseScene'
import type {Product,ExpiryBatch} from './ui'
import './warehouse3d.css'

type Place={id:number,code:string,warehouse?:string,rack?:string,shelf?:string,bin?:string}
type Balance={location_id:number,product_id:number,quantity:number|string}
type Item={name:string,sku:string,barcode?:string|null,quantity:number,unit:string,low:boolean,expiry?:string,held:boolean}
type Cell=Slot & {code:string,warehouse:string,items:Item[]}
type Props={moves:EventRow[],locations:Place[],products:Product[],batches:ExpiryBatch[],holds:{product_id:number,status:string}[],
  token:string,online:boolean,refresh:()=>Promise<void>,go:(name:string,sku?:string)=>void}
const labels={ok:'В наличии',low:'Мало',expiry:'Срок ≤ 30 дней',hold:'Есть резерв',empty:'Свободно'}
const demoCells:Cell[]=Array.from({length:48},(_,i)=>{
  const rack='A-0'+(1+Math.floor(i/12)),shelf=String(1+Math.floor(i%12/4)),bin=String(1+i%4)
  const state=i%7===0?'empty':i%9===0?'expiry':i%5===0?'low':i%4===0?'hold':'ok'
  return {id:i+1,rack,shelf,bin,code:[rack,shelf,bin].join('-'),warehouse:'Учебный склад',state,
    items:state==='empty'?[]:[{name:['Кофе','Сахар','Мука','Чай','Какао'][i%5],sku:'DEMO-'+(100+i),
      quantity:state==='low'?2:12+i,unit:'упак.',low:state==='low',expiry:state==='expiry'?'Скоро истекает':undefined,held:state==='hold'}]}
})

function makeCells({locations,products,batches,holds}:Props,stock:Balance[]):Cell[]{
  const catalog=new Map(products.map(p=>[p.id,p]))
  const reserved=new Set(holds.filter(h=>h.status==='active').map(h=>h.product_id))
  const expiry=new Map<string,string>()
  for(const b of batches)if(b.expires_at&&!expiry.has(b.sku))expiry.set(b.sku,b.expires_at)
  const byPlace=new Map<number,Item[]>()
  for(const row of stock){
    const p=catalog.get(row.product_id)
    if(!p||Number(row.quantity)<=0)continue
    if(!byPlace.has(row.location_id))byPlace.set(row.location_id,[])
    byPlace.get(row.location_id)!.push({...p,quantity:Number(row.quantity),low:p.quantity<=p.minimum_quantity,
      held:reserved.has(p.id),expiry:expiry.get(p.sku)})
  }
  return locations.map(l=>{
    const items=byPlace.get(l.id)||[]
    const state=!items.length?'empty':items.some(p=>p.expiry)?'expiry':items.some(p=>p.low)?'low':items.some(p=>p.held)?'hold':'ok'
    return {id:l.id,code:l.code,warehouse:l.warehouse||'Без склада',rack:l.rack||'',shelf:l.shelf||'',bin:l.bin||'',items,state}
  })
}

const demoMoves:EventRow[]=[]
for(const cell of demoCells){
  const p=cell.items[0]
  if(!p)continue
  const add=(kind:string,quantity:number,from:number|null,to:number|null)=>{
    const id=demoMoves.length+1
    demoMoves.push({id,sku:p.sku,product:p.name,quantity,kind,actor:id%2?'Анна':'Иван',
      created_at:new Date(Date.UTC(2026,11,17,6,id*7)).toISOString(),source_location_id:from,destination_location_id:to})
  }
  if(cell.id%3===0){
    add('receipt',p.quantity,null,1)
    add('transfer',p.quantity,1,cell.id)
  }else{
    add('receipt',p.quantity+3,null,cell.id)
    add('shipment',3,cell.id,null)
  }
}
function timelineLabel(e:EventRow,places:Map<number,string>){
  const address=(id?:number|null)=>id?places.get(id)||'Другой склад':'Вне склада'
  return [stamp(e.created_at).toLocaleString('ru-RU'),actions[e.kind]||e.kind,e.product+' × '+e.quantity,
    address(e.source_location_id)+' → '+address(e.destination_location_id),e.actor].filter(Boolean).join(' · ')
}

export default function Warehouse3D(props:Props){
  const [mapOpen,toggleMap]=useState(false)
  const [demo,setDemo]=useState(false),[warehouse,setWarehouse]=useState(''),[query,setQuery]=useState('')
  const [cells,setCells]=useState<Cell[]>(),[error,setError]=useState(false),[unsupported,setUnsupported]=useState(false)
  const [selected,select]=useState(0),[filter,setFilter]=useState(''),[time,setTime]=useState('')
  const [history,setHistory]=useState<EventRow[]>([])
  const [cursor,seek]=useState<number|null>(null),[playing,play]=useState(false),[speed,setSpeed]=useState(1)
  const [catalog,setCatalog]=useState(new Map<string,Item>())
  const [missing,setMissing]=useState(false)
  const canvas=useRef<HTMLCanvasElement>(null)
  const view=useRef<ReturnType<typeof warehouseScene>|null>(null)
  const {token,locations,online}=props
  useEffect(()=>{
    const controller=new AbortController()
    if(!online)return
    fetch('/api/stock/by-location',{headers:{Authorization:'Bearer '+token},signal:controller.signal})
      .then(async r=>{
        if(!r.ok)throw Error()
        const data:Balance[]=await r.json()
        if(controller.signal.aborted)return
        const result=makeCells(props,data)
        const sum=new Map<number,number>()
        for(const row of data)sum.set(row.product_id,(sum.get(row.product_id)||0)+Number(row.quantity))
        const mismatch=props.products.some(p=>Math.abs(p.quantity-(sum.get(p.id)||0))>.0001)
        if(mismatch||sum.size>props.products.length)throw Error()
        const ordered=[...props.moves].sort((a,b)=>a.id-b.id)
        const last=r.headers.get('X-Last-Movement')
        if(last!==null&&Number(last)!==(ordered.at(-1)?.id||0))throw Error()
        const moves=ordered.filter(m=>m.source_location_id||m.destination_location_id)
        setMissing(moves.length!==ordered.length)
        setHistory(moves)
        setCatalog(new Map(props.products.map(p=>[p.sku,{...p,low:false,held:false}])))
        setCells(result);setError(false);setTime(new Date().toLocaleTimeString('ru-RU'))
      }).catch(()=>{if(!controller.signal.aborted)setError(true)})
    return ()=>controller.abort()
  },[token,locations,online])
  const all=demo?demoCells:cells||[]
  const names=[...new Set(all.map(c=>c.warehouse))]
  const current=names.includes(warehouse)?warehouse:names[0]
  const live=all.filter(c=>c.warehouse===current)
  const ids=new Map(all.map(c=>[c.id,c.code]))
  const local=new Set(live.map(c=>c.id))
  const events=(demo?demoMoves:history).filter(e=>local.has(e.source_location_id||0)||local.has(e.destination_location_id||0))
  const end=events.length, pos=Math.min(cursor??end,end)
  const past=cursor!==null
  const snapshot=past?rewind(live,events,pos,demo?new Map(demoCells.flatMap(c=>c.items.map(p=>[p.sku,p] as const))):catalog):null
  const rows:Cell[]=snapshot?live.map(c=>{
    const items=[...snapshot.stock.get(c.id)!.values()].map(p=>({...p,held:false,low:false,expiry:undefined}))
    return {...c,items,state:items.length?'ok':'empty'}
  }):live
  const event=events[playing?pos:pos-1]
  function jump(n:number|null){play(false);seek(n);setFilter('');select(0)}
  function toggle(){
    if(playing){play(false);return}
    view.current?.reset();jump(pos>=end?Math.max(0,end-30):pos);play(true)
  }
  const active=rows.find(c=>c.id===selected)
  const key=JSON.stringify(rows.map(({id,rack,shelf,bin,state})=>({id,rack,shelf,bin,state})))
  useEffect(()=>{
    if(!canvas.current||!rows.length)return
    try{
      view.current=warehouseScene(canvas.current,rows,select)
      setUnsupported(false)
    }catch{setUnsupported(true)}
    return ()=>{view.current?.dispose();view.current=null}
  },[key,demo])
  useEffect(()=>{view.current?.select(selected)},[key,selected,demo])
  const latest=events.at(-1)?.id||0
  const seen=useRef({current,demo,latest})
  useEffect(()=>{
    const previous=seen.current
    seen.current={current,demo,latest}
    if(!past&&!demo&&!previous.demo&&previous.current===current&&latest>previous.latest){
      const e=events.at(-1)!
      const stop=view.current?.animate(e.source_location_id||0,e.destination_location_id||0,1200)
      const timer=setTimeout(()=>stop?.(),1300)
      return ()=>{clearTimeout(timer);stop?.()}
    }
  },[latest,current,demo,key,past])
  useEffect(()=>{
    if(!playing)return
    if(!event){play(false);return}
    const duration=1100/speed
    const stop=view.current?.animate(event.source_location_id||0,event.destination_location_id||0,duration)
    const timer=setTimeout(()=>{seek(pos+1);if(pos+1>=end)play(false)},duration+50)
    return ()=>{clearTimeout(timer);stop?.()}
  },[playing,pos,speed,key,end])
  const q=query.trim().toLowerCase()
  const matches=rows.filter(c=>(!filter||c.state===filter)&&[c.code,'NXLOC'+c.id,...c.items.flatMap(p=>[p.name,p.sku,p.barcode||''])].some(s=>s.toLowerCase().includes(q)))
  function reset(){select(0);setFilter('');setQuery('');view.current?.reset()}
  function focus(id:number){select(id);view.current?.select(id,true)}
  return <div className="vision">
    <div className="welcome"><div><div className="eyebrow">NEXORA VISION</div><h1>3D-склад</h1>
      <p>{demo?'Демонстрационные данные · изменения не сохраняются':'Схема по адресам хранения · автообновление раз в минуту'}</p></div>
      <button className="filter" onClick={()=>props.go('Цистерны')}>Цистерны</button>
      <button className="filter" onClick={()=>{jump(null);reset();setDemo(!demo)}}>{demo?'К моим складам':'Деморежим'}</button>
    </div>
    {!demo&&(error||!online)&&<p role="alert">Не удалось сверить остатки. {cells&&'Показан предыдущий снимок.'} <button className="filter" onClick={props.refresh}>Повторить</button></p>}
    {!rows.length?<div className="panel">{cells?'Адресов пока нет. ':error||!online?'Нет данных':'Загрузка…'}
      {cells&&<button className="filter" onClick={()=>props.go('Склад')}>Открыть склад</button>}</div>:
    <div className="panel vx-panel">
      <div className="vx-bar">
        <select aria-label="Склад" value={current} onChange={e=>{jump(null);reset();setWarehouse(e.target.value)}}>{names.map(n=><option key={n}>{n}</option>)}</select>
        <span>Занято {rows.filter(c=>c.items.length).length} из {rows.length}</span>
        {!demo&&<button title="Обновить" onClick={props.refresh}><RefreshCw size={15}/> {time}</button>}
      </div>
      <section className="vx-time">
        <div><b>Машина времени</b>
          <button disabled={!end} onClick={toggle}>{playing?'Ⅱ Пауза':pos===end?'▶ Последние '+Math.min(30,end):'▶ Продолжить'}</button>
          <button disabled={!pos} onClick={()=>jump(pos-1)} title="Назад">‹</button>
          <input type="range" min="0" max={end} value={pos} aria-label="История склада" onChange={e=>jump(+e.target.value)}/>
          <button disabled={pos===end} onClick={()=>jump(pos+1)} title="Вперёд">›</button>
          <span>{pos} / {end}</span>
          <select aria-label="Скорость" value={speed} onChange={e=>setSpeed(+e.target.value)}>{[.5,1,2,4].map(v=><option key={v} value={v}>{v}×</option>)}</select>
          <button aria-pressed={!past} onClick={()=>jump(null)}>Сейчас</button>
        </div>
        {end>0&&<label>Перейти к моменту <input type="datetime-local" key={current} step="1" onChange={e=>{
          if(!e.target.value)return
          const at=new Date(e.target.value).getTime()
          const next=events.findIndex(row=>stamp(row.created_at).getTime()>at)
          jump(next<0?end:next)
        }}/></label>}
        <p>{!end?'Нет адресных движений':event?timelineLabel(event,ids):'До первого адресного движения'}</p>
        {past&&<small>Архив · только количество по адресам · шаг соответствует одной операции</small>}
        {((missing&&!demo)||snapshot?.incomplete)&&<p role="alert">История неполная. Часть движений нельзя восстановить по адресам.</p>}
      </section>
      <button className="rack-map-toggle" aria-expanded={mapOpen} onClick={()=>toggleMap(!mapOpen)}><Box size={16}/>{mapOpen?'Свернуть карту полок':'Карта полок'}</button>
      {mapOpen&&<RackMap rows={rows.map(c=>({...c,color:colors[c.state]}))} selected={selected} shown={new Set(matches.map(c=>c.id))}
        onPick={id=>{play(false);focus(id);canvas.current?.scrollIntoView({block:'nearest'})}}/>}
      <div className="vx-layout">
        <div className="vx-scene">
          <canvas ref={canvas} aria-label="Трёхмерная схема склада"/>
          {unsupported?<p>Для 3D нужен WebGL 2. Содержимое доступно в списке.</p>:<>
            <div className="vx-tools">{([[Plus,'Приблизить',()=>view.current?.zoom(1.3)],[Minus,'Отдалить',()=>view.current?.zoom(1/1.3)],[RotateCcw,'Общий вид',reset]] as const).map(([Icon,title,fn])=><button key={title} title={title} onClick={fn}><Icon size={18}/></button>)}</div>
            <small>Тяните для вращения · колесо или два пальца для масштаба</small></>}
        </div>
        <div className="vx-side">
          <label><Search size={16}/><input placeholder="Товар, артикул, адрес" value={query} onChange={e=>{setQuery(e.target.value);select(0)}} onKeyDown={e=>{if(e.key==='Enter'&&matches.length)focus(matches[0].id)}}/></label>
          {active&&<div className="vx-detail">
            <button title="Приблизить ячейку" onClick={()=>focus(active.id)}><Scan size={18}/>{active.code}</button>
            <p>Стеллаж {active.rack||'—'} · Полка {active.shelf||'—'} · Ячейка {active.bin||'—'}</p>
            {!active.items.length&&<p>Свободно</p>}
            {active.items.map(p=><div key={p.sku}>
              <b>{p.name} · {p.quantity} {p.unit}</b><p>{p.sku}</p>
              {p.low&&<p>Остаток на минимуме или ниже</p>}{p.held&&<p>Есть активный резерв</p>}{p.expiry&&<p>Срок партии · {p.expiry}</p>}
              {!demo&&<button onClick={()=>props.go('Товары',p.sku)}>Открыть товар →</button>}
            </div>)}
          </div>}
          <strong>Адреса · {matches.length}</strong>
          <div className="vx-list">{matches.map(c=><button key={c.id} aria-pressed={selected===c.id} onClick={()=>focus(c.id)}>
            <Box size={17} color={colors[c.state]}/><span>{c.code}<small>{c.items.map(p=>p.name).join(', ')||'Свободно'}</small></span></button>)}
            {!matches.length&&<p>Совпадений нет</p>}</div>
        </div>
      </div>
      <div className="vx-key">{((past?["ok","empty"]:Object.keys(colors)) as Slot['state'][]).map(k=><button key={k} aria-pressed={filter===k} onClick={()=>{setFilter(filter===k?'':k);select(0)}}><i style={{background:colors[k]}}/>{labels[k]}</button>)}</div>
    </div>}
    <p>Цвет показывает приоритетный статус товара по всем складам. Резервы и сроки партий в NEXORA учитываются без привязки к ячейке. Количество указано в карточке ячейки.</p>
  </div>
}
