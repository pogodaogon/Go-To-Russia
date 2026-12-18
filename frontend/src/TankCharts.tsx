import {useState} from 'react'
import {colors} from './tankScene'
import type {MovementRow} from './ui'
import {stamp} from './timeline'
import './tankCharts.css'

const fmt=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:3})
type Props={history:MovementRow[],names:string[],skus:string[],initial:number[],values:number[],pos:number,jump:(i:number)=>void}
export function TankCharts({history,names,skus,initial,values,pos,jump}:Props){
  const [picked,pick]=useState(-1)
  if(values.some(v=>v<0))return <p role="alert">Невозможно построить график. Проверьте отрицательные остатки.</p>
  const total=values.reduce((n,v)=>n+Math.max(0,v),0)
  const end=history.length
  const start=Math.max(0,Math.min(end-60,pos-30))
  const length=Math.min(end,60)
  const levels=[...initial]
  for(let n=0;n<start;n++)levels[skus.indexOf(history[n].sku)]+=Number(history[n].quantity_delta)
  const series=[levels.slice()]
  for(const e of history.slice(start,start+length)){
    const i=skus.indexOf(e.sku)
    levels[i]=Math.round((levels[i]+Number(e.quantity_delta))*1000)/1000
    series.push(levels.slice())
  }
  const max=Math.max(.001,...series.flatMap(v=>picked<0?v:[v[picked]]))
  const x=(i:number)=>8+584*i/(length||1)
  const y=(v:number)=>145-130*Math.max(0,v)/max
  let offset=0
  const stops=values.map((v,i)=>{
    const from=offset
    offset+=100*Math.max(0,v)/(total||1)
    return colors[i]+' '+from+'% '+offset+'%'
  })
  const toggle=(i:number)=>pick(i===picked?-1:i)
  const event=history[pos-1]
  return <section className="tc-board">
    <div className="tc-mix">
      <div className="tc-ring" style={{background:total?'conic-gradient('+stops.join(',')+')':'#354159'}}>
        <button onClick={()=>pick(-1)} title="Все жидкости"><small>{picked<0?'Всего':names[picked]}</small>
          <b>{fmt(picked<0?total:values[picked])}</b>литров</button>
      </div>
      <div>{names.map((name,i)=><button key={name} onClick={()=>toggle(i)} aria-pressed={i===picked}>
        <i style={{background:colors[i]}}/>{name}<b>{total?fmt(Math.round(1000*values[i]/total)/10)+'%':'—'}</b>
      </button>)}</div>
    </div>
    <div className="tc-chart">
      <div><b>Динамика остатков</b><small>{event?stamp(event.created_at).toLocaleString('ru-RU'):'До первой операции'}</small></div>
      {!end?<p>Нет движений. Нажмите «Показать пример», чтобы увидеть график.</p>:<>
        <small>{fmt(max)} л</small>
        <div className="tc-plot">
          <svg viewBox="0 0 600 152" preserveAspectRatio="none" aria-hidden="true">
            {[15,47.5,80,112.5,145].map(v=><path key={v} d={'M8 '+v+'H592'} stroke="#37405a" strokeDasharray="4 5"/>)}
            {names.map((name,i)=>picked<0||picked===i?<path key={name} d={series.map((v,j)=>(j?'H'+x(j)+'V':'M8 ')+y(v[i])).join(' ')}
              stroke={colors[i]} strokeWidth="2.6" vectorEffect="non-scaling-stroke" fill="none" strokeLinejoin="round"/>:null)}
            <path d={'M'+x(pos-start)+' 0 V150'} stroke="#e6ecff" strokeDasharray="3 3"/>
            {values.map((v,i)=>picked<0||picked===i?<circle key={i} cx={x(pos-start)} cy={y(v)} r="5" stroke="#151b29" strokeWidth="2" fill={colors[i]}/>:null)}
          </svg>
          <input type="range" min={start} max={start+length} value={pos} aria-label="Операция на графике остатков" onChange={e=>jump(+e.target.value)}/>
        </div>
        <div><small>Шаг {start}</small><small>Выберите точку · {pos} из {end}</small><small>Шаг {start+length}</small></div>
      </>}
    </div>
  </section>
}

export function LiquidBalance({moves,names,skus}:{moves:MovementRow[],names:string[],skus:string[]}){
  const rows=skus.map(sku=>{
    const list=moves.filter(m=>m.sku===sku)
    const sum=(sign:number)=>list.reduce((v,m)=>v+Math.max(0,Number(m.quantity_delta)*sign),0)
    return {plus:sum(1),minus:sum(-1)}
  })
  const max=Math.max(.001,...rows.flatMap(r=>[r.plus,r.minus]))
  return <div className="tc-balance">
    <div><span>Выбыло, л</span><b>Оборот</b><span>Поступило, л</span></div>
    {rows.map(({plus,minus},i)=><div key={i}>
      <div><i style={{width:minus/max*100+'%'}}/><b>{fmt(minus)}</b></div>
      <b>{names[i]}</b>
      <div><i style={{width:plus/max*100+'%'}}/><b>{fmt(plus)}</b></div>
    </div>)}
  </div>
}
