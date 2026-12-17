import {useEffect,useRef,useState} from 'react'
import {Box, Minus, Plus, RotateCcw, Scan, Search, RefreshCw} from 'lucide-react'
import {warehouseScene, colors, type Slot} from './warehouseScene'
import type {Product,ExpiryBatch} from './ui'
import './warehouse3d.css'

type Place={id:number,code:string,warehouse?:string,rack?:string,shelf?:string,bin?:string}
type Balance={location_id:number,product_id:number,quantity:number|string}
type Item={name:string,sku:string,barcode?:string|null,quantity:number,unit:string,low:boolean,expiry?:string,held:boolean}
type Cell=Slot & {code:string,warehouse:string,items:Item[]}
type Props={locations:Place[],products:Product[],batches:ExpiryBatch[],holds:{product_id:number,status:string}[],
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

export default function Warehouse3D(props:Props){
  const [demo,setDemo]=useState(false),[warehouse,setWarehouse]=useState(''),[query,setQuery]=useState('')
  const [cells,setCells]=useState<Cell[]>(),[error,setError]=useState(false),[unsupported,setUnsupported]=useState(false)
  const [selected,select]=useState(0),[filter,setFilter]=useState(''),[time,setTime]=useState('')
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
        setCells(result);setError(false);setTime(new Date().toLocaleTimeString('ru-RU'))
      }).catch(()=>{if(!controller.signal.aborted)setError(true)})
    return ()=>controller.abort()
  },[token,locations,online])
  const all=demo?demoCells:cells||[]
  const names=[...new Set(all.map(c=>c.warehouse))]
  const current=names.includes(warehouse)?warehouse:names[0]
  const rows=all.filter(c=>c.warehouse===current)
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
  const q=query.trim().toLowerCase()
  const matches=rows.filter(c=>(!filter||c.state===filter)&&[c.code,'NXLOC'+c.id,...c.items.flatMap(p=>[p.name,p.sku,p.barcode||''])].some(s=>s.toLowerCase().includes(q)))
  function reset(){select(0);setFilter('');setQuery('');view.current?.reset()}
  function focus(id:number){select(id);view.current?.select(id,true)}
  return <div className="vision">
    <div className="welcome"><div><div className="eyebrow">NEXORA VISION</div><h1>3D-склад</h1>
      <p>{demo?'Демонстрационные данные · изменения не сохраняются':'Схема по адресам хранения · автообновление раз в минуту'}</p></div>
      <button className="filter" onClick={()=>{reset();setDemo(!demo)}}>{demo?'К моим складам':'Деморежим'}</button>
    </div>
    {!demo&&(error||!online)&&<p role="alert">Не удалось сверить остатки. {cells&&'Показан предыдущий снимок.'} <button className="filter" onClick={props.refresh}>Повторить</button></p>}
    {!rows.length?<div className="panel">{cells?'Адресов пока нет. ':error||!online?'Нет данных':'Загрузка…'}
      {cells&&<button className="filter" onClick={()=>props.go('Склад')}>Открыть склад</button>}</div>:
    <div className="panel vx-panel">
      <div className="vx-bar">
        <select aria-label="Склад" value={current} onChange={e=>{reset();setWarehouse(e.target.value)}}>{names.map(n=><option key={n}>{n}</option>)}</select>
        <span>Занято {rows.filter(c=>c.items.length).length} из {rows.length}</span>
        {!demo&&<button title="Обновить" onClick={props.refresh}><RefreshCw size={15}/> {time}</button>}
      </div>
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
      <div className="vx-key">{(Object.keys(colors) as Slot['state'][]).map(k=><button key={k} aria-pressed={filter===k} onClick={()=>{setFilter(filter===k?'':k);select(0)}}><i style={{background:colors[k]}}/>{labels[k]}</button>)}</div>
    </div>}
    <p>Цвет показывает приоритетный статус товара по всем складам. Резервы и сроки партий в NEXORA учитываются без привязки к ячейке. Количество указано в карточке ячейки.</p>
  </div>
}
