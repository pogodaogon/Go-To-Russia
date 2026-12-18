import {useId,useState} from 'react'
import {stamp} from './timeline'
import {workdays,localDay} from './forecastMath'
import type {MovementRow} from './ui'
import './visualCharts.css'

const tones=['#47dcbc','#a18aff','#62b8ff','#ffb567','#f37e9e','#90a0bb']
const num=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:3})
type Slice={name:string,value:number}
function Ring({slices,unit,selected,onPick,colors=tones}:{colors?:string[],slices:Slice[],unit:string,selected:number,onPick:(index:number)=>void}){
  const total=slices.reduce((n,s)=>n+s.value,0)
  let offset=0
  return <div className="nx-breakdown">
    <div className="nx-ring">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle cx="60" cy="60" r="51" fill="none" stroke="#313747" strokeWidth="10"/>
        {slices.map(({name,value},i)=>{
          const length=total?100*value/total:0,start=offset
          offset+=length
          return length>0&&<circle key={name} cx="60" cy="60" r="51" pathLength="100" fill="none"
            stroke={colors[i]} strokeWidth={i===selected?14:10} opacity={selected<0||selected===i?1:.27}
            strokeDasharray={Math.max(length*.8,length-(length===100?0:.65))+' 100'} strokeDashoffset={-start}
            transform="rotate(-90 60 60)" onClick={()=>onPick(i)}/>
        })}
      </svg>
      <button title="Показать все" onClick={()=>onPick(-1)}><b>{num(selected<0?total:slices[selected].value)}</b>{unit}</button>
    </div>
    <div className="nx-slices">{slices.map(({name,value},i)=><button key={name} aria-pressed={i===selected} onClick={()=>onPick(i)}>
      <i style={{background:colors[i]}}/>{name}<b>{value}</b><small>{total?Math.round(value*100/total)+'%':'—'}</small>
    </button>)}</div>
  </div>
}

export function StockMix({items}:{items:{name:string,stock:number,minimum:number,free:number}[]}){
  const [picked,pick]=useState(-1)
  const groups=['Нет остатка','Всё в резерве','На минимуме','Выше минимума']
  const rows=items.map(p=>({...p,group:p.stock<=0?0:p.free<=0?1:+p.free<=+p.minimum?2:3}))
  return <section className="panel nx-mix">
    <h2>Доступность запасов</h2><small>Только активный каталог</small>
    <Ring colors={["#ff839c","#94a4ff","#ffbd65","#45daba"]} unit="поз." selected={picked} onPick={i=>pick(i===picked?-1:i)}
      slices={groups.map((name,i)=>({name,value:rows.filter(r=>r.group===i).length}))}/>
    <p>{picked<0?'Выберите группу, чтобы увидеть товары':rows.filter(r=>r.group===picked).map(r=>r.name).join(' · ')||'Нет позиций в группе'}</p>
  </section>
}

export function Activity({moves}:{moves:MovementRow[]}){
  const [period,choose]=useState(7),[picked,pick]=useState(-1),[focus,inspect]=useState(-1)
  const groups=['Приёмки','Отгрузки','Производство','Перемещения','Списания','Прочее']
  const today=localDay(new Date())
  const buckets=Array.from({length:period},(_,i)=>{
    const date=new Date()
    date.setDate(date.getDate()+1-period+i)
    return {date,counts:groups.map(()=>0)}
  })
  for(const m of moves){
    const row=buckets[period-1+localDay(stamp(m.created_at))-today]
    if(!row)continue
    const index=m.kind==='receipt'?0:m.kind==='shipment'?1:m.kind.startsWith('production_')?2:m.kind==='transfer'?3:m.kind==='writeoff'?4:5
    row.counts[index]++
  }
  const slices=groups.map((name,i)=>({name,value:buckets.reduce((n,b)=>n+b.counts[i],0)}))
  const count=(arr:number[])=>picked<0?arr.reduce((a,b)=>a+b,0):arr[picked]
  const max=Math.max(1,...buckets.map(b=>count(b.counts)))
  const active=buckets[focus]
  return <section className="panel flow nx-activity">
    <div className="block-title"><h2>Движение товаров</h2>
      <select aria-label="Период графика" value={period} onChange={e=>{choose(+e.target.value);inspect(-1)}}>
        {[7,14,30].map(n=><option key={n} value={n}>{n} дней</option>)}</select></div>
    <Ring slices={slices} unit="движений" selected={picked} onPick={i=>{pick(i===picked?-1:i);inspect(-1)}}/>
    <div className="nx-columns">{buckets.map(({date,counts},j)=><button key={j} aria-label={date.toLocaleDateString('ru-RU')+' · '+count(counts)}
      onFocus={()=>inspect(j)} onMouseEnter={()=>inspect(j)} onClick={()=>inspect(j)} aria-pressed={focus===j}>
      {counts.map((n,i)=>n>0&&(picked<0||i===picked)&&<i key={i} style={{height:92*n/max+'%',background:tones[i]}}/>)}
      {(period===7||j%Math.ceil(period/7)===0)&&<small>{date.toLocaleDateString('ru-RU',period===7?{weekday:'short'}:{day:'2-digit',month:'2-digit'})}</small>}
    </button>)}</div>
    <small>{active?active.date.toLocaleDateString('ru-RU')+' · '+(groups[picked]||'Все движения')+' · '+count(active.counts):
      slices.some(s=>s.value)?'Выберите вид движения и день · по строкам журнала':'За период движений нет'}</small>
  </section>
}

export function Projection({free,rate,minimum,week,arrival,need,days}:{free:number,rate:number,minimum:number,week:number,arrival:number|null,need:number,days:number}){
  const [point,setPoint]=useState<number>()
  const id=useId(),today=localDay(new Date())
  const end=Math.min(365,Math.max(7,(arrival??0)+days))
  const base=(n:number)=>Math.max(0,free-rate*workdays(today,n,week))
  const stock=(n:number)=>arrival===null||n<arrival?base(n):
    Math.max(0,base(arrival)+need-rate*workdays(today+arrival,n-arrival,week))
  const values=Array.from({length:end+1},(_,n)=>stock(n))
  const top=Math.max(.001,minimum,free,...values)
  const x=(n:number)=>6+288*n/end,y=(v:number)=>98-86*v/top
  const path=values.map((v,n)=>(arrival===n?x(n)+','+y(base(n))+' ':'')+x(n)+','+y(v)).join(' ')
  const selected=Math.min(point??arrival??end,end)
  const date=new Date()
  date.setDate(date.getDate()+selected)
  const label=date.toLocaleDateString('ru-RU',{day:'numeric',month:'short'})
  return <div className="nx-projection">
    <div><span>Прогноз · {label}</span><b>{num(values[selected])} л</b></div>
    <svg viewBox="0 0 300 106" aria-hidden="true">
      <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor="#52dcbb" stopOpacity=".4"/><stop offset="1" stopColor="#52dcbb" stopOpacity="0"/></linearGradient></defs>
      <polygon points={'6,98 '+path+' 294,98'} fill={'url(#'+id+')'}/>
      <path d={'M6 '+y(minimum)+' H294'} stroke="#ffc078" strokeDasharray="4 4"/>
      <polyline points={path} fill="none" stroke="#55e3c4" strokeWidth="2.5" strokeLinejoin="round"/>
      {arrival!==null&&arrival<=end&&<path d={'M'+x(arrival)+' 4 V100'} stroke="#b09bff" strokeWidth="2" strokeDasharray="3 3"/>}
      <path d={'M'+x(selected)+' 8 V98'} stroke="#ffffff70"/>
      <circle cx={x(selected)} cy={y(values[selected])} r="4" fill="white" stroke="#249d85" strokeWidth="2"/>
    </svg>
    <input aria-label="День прогноза" aria-valuetext={label+' · '+num(values[selected])+' л'} type="range" min={0} max={end} value={selected} onChange={e=>setPoint(+e.target.value)}/>
    <div><span>Сегодня</span><span>+{end} дн.</span></div>
    <small>Оранжевая линия — минимум{arrival!==null&&arrival<=end?' · фиолетовая — поставка по плану':''}</small>
  </div>
}
