import {ArrowUpRight, Sparkles} from 'lucide-react'
import type {Product,MovementRow} from './ui'
import {stamp} from './timeline'
import './stockVisuals.css'

const palette=['#43e4bb','#ffb361','#63baff']
const codes=['NX-ALK','NX-ACID','NX-WATER']
const fmt=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:3})

function Vessel({index,level}:{index:number,level:number}){
  const tone=palette[index],id='vessel'+index
  const y=85-level*60
  return <svg width="74" height="96" viewBox="0 0 84 106" aria-hidden="true">
    <defs>
      <linearGradient id={id}><stop stopColor="#526782"/><stop offset=".27" stopColor="#bccce0"/><stop offset=".52" stopColor="#667992"/><stop offset="1" stopColor="#29364c"/></linearGradient>
      <linearGradient id={id+'L'}><stop stopColor={tone}/><stop offset="1" stopColor={tone} stopOpacity=".4"/></linearGradient>
    </defs>
    <ellipse cx="42" cy="94" rx="38" ry="9" fill="#060b17" opacity=".48"/>
    <path d="M12 22V87a30 8 0 0 0 60 0V22" fill={'url(#'+id+')'} stroke="#94a7ba"/>
    <path d="M15 24V85a27 7 0 0 0 54 0V24" fill="#121e31" opacity=".88"/>
    {level>0&&<><path d={'M15 '+y+'V85a27 7 0 0 0 54 0V'+y} fill={'url(#'+id+'L)'}/><ellipse cx="42" cy={y} rx="27" ry="6" fill={tone}/></>}
    {[24,45,66,85].map(v=><path key={v} d={'M12 '+v+'a30 8 0 0 0 60 0'} stroke="#c2d4eb" strokeOpacity=".6" strokeWidth="1.5" fill="none"/>)}
    <path d="M12 22Q14 9 42 9T72 22a30 8 0 0 1-60 0" fill={'url(#'+id+')'}/>
    <rect x="32" y="6" width="20" height="8" rx="3" fill="#41536e"/><ellipse cx="42" cy="6" rx="10" ry="3" fill={tone}/>
    <path d="M23 32V82" stroke="#fff" opacity=".14" strokeWidth="5"/>
    {Array.from({length:9},(_,i)=><path key={i} d={'M54 '+(35+6*i)+'h'+(i%2?4:8)} stroke="#b6cee1"/>)}
    <path d="M14 88a28 7 0 0 0 56 0" stroke={tone} strokeWidth="3" fill="none"/>
  </svg>
}

export function LiquidOverview({products,go}:{products:Product[],go:(s:string)=>void}){
  const items=codes.map(c=>products.find(p=>p.sku===c&&p.unit==='л'))
  if(!items.some(Boolean))return null
  const max=Math.max(...items.map(p=>p?.quantity||0))
  return <section className="liquid-board">
    <div><small>NEXORA VISION</small><h2>Запасы жидкостей</h2>
      <p>{max?'Уровни относительно наибольшего остатка':'Нет остатков в цистернах'}</p>
      <button onClick={()=>go('Помощник')}><Sparkles size={15}/>Прогноз закупки</button>
    </div>
    {items.map((p,i)=>p&&<button key={p.id} onClick={()=>go('Цистерны')} aria-label={'Цистерны · '+p.name}>
      <Vessel index={i} level={max?p.quantity/max:0}/>
      <span>{p.name}<strong>{fmt(p.quantity)} л</strong><small style={{color:palette[i]}}>{!p.quantity?'Пусто':p.quantity<=p.minimum_quantity?'На минимуме':'В наличии'}</small></span>
      <ArrowUpRight size={15}/>
    </button>)}
  </section>
}

export function MovementChart({history,pos,jump}:{history:MovementRow[],pos:number,jump:(n:number)=>void}){
  if(!history.length)return null
  const start=Math.max(0,Math.min(pos-13,history.length-24))
  const rows=history.slice(start,start+24)
  const max=Math.max(...rows.map(m=>Math.abs(Number(m.quantity_delta))),.001)
  return <div className="liquid-chart">
    <div><b>Движение, л</b><span>↑ Приход</span><span>↓ Выбытие</span><small>Выберите операцию</small></div>
    <div className="liquid-plot">{rows.map((m,i)=>{
      const amount=Number(m.quantity_delta)
      const title=stamp(m.created_at).toLocaleString('ru-RU')+' · '+m.product+' · '+(amount>0?'+':'')+fmt(amount)+' л'
      return <button key={m.id} title={title} aria-label={title} aria-pressed={pos===start+i+1} onClick={()=>jump(start+i+1)}>
        <i style={{height:Math.max(3,Math.abs(amount)*44/max)+'%',background:amount>0?'#43e4bb':'#ffb361',...(amount>0?{bottom:'50%'}:{top:'50%'})}}/>
      </button>
    })}</div>
  </div>
}

export function StockBar({free,reserved}:{free:number,reserved:number}){
  const sum=free+reserved
  return <div className="stock-split" aria-hidden="true"><i style={{width:sum?100*free/sum+'%':0}}/><i style={{width:sum?100*reserved/sum+'%':0}}/></div>
}
