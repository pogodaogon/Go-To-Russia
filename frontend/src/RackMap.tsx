import {useState} from 'react'
import {Box,Layers3,ScanLine} from 'lucide-react'
import './rackMap.css'

type Place={id:number,code:string,warehouse?:string,rack?:string,shelf?:string,bin?:string}
type Contents={name:string,sku:string,quantity:number,unit:string}
type Cell=Place & {items:Contents[],color?:string}
function group(rows:Cell[],key:'rack'|'shelf'){
  const map=new Map<string,Cell[]>()
  for(const row of rows){
    const name=row[key]||''
    if(!map.has(name))map.set(name,[])
    map.get(name)!.push(row)
  }
  return [...map.entries()].sort(([a],[b])=>a.localeCompare(b,'ru',{numeric:true}))
}

export function RackMap({rows,selected,onPick,shown}:{rows:Cell[],selected:number,onPick:(id:number)=>void,shown?:Set<number>}){
  return <div className="rack-plan">{group(rows,'rack').map(([rack,cells])=>{
    const busy=cells.filter(c=>c.items.length).length
    return <div key={rack} className="rack-bay">
      <div><Layers3 size={15}/><b>{rack?'Стеллаж '+rack:'Без стеллажа'}</b><small>{busy} / {cells.length}</small></div>
      {group(cells,'shelf').reverse().map(([shelf,bins])=><div key={shelf} className="rack-line">
        <small title="Полка">{shelf||'—'}</small>
        <div>{bins.sort((a,b)=>(a.bin||'').localeCompare(b.bin||'','ru',{numeric:true})).map(c=>{
          const color=c.color||(c.items.length?'#48d7b6':'#91a1bb')
          const hint=c.code+' · '+(c.items.map(x=>x.name+' '+x.quantity+' '+x.unit).join(', ')||'Свободно')
          return <button key={c.id} title={hint} aria-label={hint} aria-pressed={selected===c.id}
            disabled={!!shown&&!shown.has(c.id)} onClick={()=>onPick(c.id)}
            style={{color,borderColor:color+'88',backgroundColor:color+(c.items.length?'29':'09'),borderStyle:c.items.length?'solid':'dashed'}}>
            {c.items.length?<Box size={14}/>:<ScanLine size={14}/>}{c.bin||c.code}
          </button>
        })}</div>
      </div>)}
    </div>
  })}</div>
}

type Stock={location_id:number,product_id:number,product:string,quantity:number,sku:string}
export function StorageMap({places,stock,products,go}:{places:Place[],stock:Stock[],products:{id:number,unit:string}[],go:(s:string)=>void}){
  const [site,setSite]=useState(''),[mode,filter]=useState(0),[picked,pick]=useState(0)
  const contents=new Map<number,Contents[]>()
  const units=new Map(products.map(p=>[p.id,p.unit]))
  for(const r of stock){
    if(Number(r.quantity)<=0)continue
    if(!contents.has(r.location_id))contents.set(r.location_id,[])
    contents.get(r.location_id)!.push({name:r.product,sku:r.sku,quantity:Number(r.quantity),unit:units.get(r.product_id)||''})
  }
  const warehouses=[...new Set(places.map(p=>p.warehouse||'Без склада'))]
  if(!warehouses.length)return null
  const warehouse=warehouses.includes(site)?site:warehouses[0]
  const rows=places.filter(p=>(p.warehouse||'Без склада')===warehouse).map(p=>({...p,items:contents.get(p.id)||[]}))
  const used=rows.filter(c=>c.items.length).length
  const percent=used/rows.length*100
  const visible=rows.filter(r=>!mode||(mode===1?!!r.items.length:!r.items.length))
  const current=visible.find(c=>c.id===picked)||visible[0]
  return <section className="storage-map panel">
    <div className="storage-head"><h2>Карта хранения</h2>
      <select aria-label="Склад на карте" value={warehouse} onChange={e=>{setSite(e.target.value);filter(0);pick(0)}}>{warehouses.map(w=><option key={w}>{w}</option>)}</select>
      <button className="filter" onClick={()=>go('3D-склад')}><Box size={16}/> Открыть 3D</button>
    </div>
    <div className="storage-body">
      <div className="rack-summary">
        <div className="rack-ring" style={{background:'conic-gradient(#4bdab8 '+percent+'%,#384461 0)'}}>
          <div><b>{Math.round(percent)}%</b>занято</div>
        </div>
        <div>{['Все адреса','Занято','Свободно'].map((s,i)=><button key={s} onClick={()=>{filter(i);pick(0)}} aria-pressed={mode===i}>{s}<b>{[rows.length,used,rows.length-used][i]}</b></button>)}</div>
      </div>
      <div><RackMap rows={rows} selected={current?.id||0} onPick={pick} shown={new Set(visible.map(c=>c.id))}/>
        <div className="rack-info">{current?<><b>{current.code}</b>{current.items.length?current.items.map(item=><div key={item.sku}>{item.name} · {item.sku} · {item.quantity} {item.unit}</div>):<span>Свободный адрес</span>}</>:'Нет адресов по фильтру'}</div>
      </div>
    </div>
  </section>
}
