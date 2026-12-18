import {StockMix} from './VisualCharts'
import { useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import './analytics.css'

type Item={
  sku:string,name:string,category:string,unit:string,stock:number,cost:number,value:number,
  reserved:number,free:number,pending:number,minimum:number,sales:number,demand:number,daily:number,
  average:number,turnover:number|null,last:string|null,inactive:number,stagnant:boolean,
  loss:number,written:number,order:number,budget:number,urgent:boolean,remaining:number|null,
  abc:string,share:number,depletion:string|null
}
type Period={date:string,incoming:number,outgoing:number,loss:number}
type Data={
  rows:Item[], categories:string[], today:string,start:string,end:string,days:number,bucket:number,
  warehouses:{name:string,value:number}[], suppliers:{name:string,receipts:number,received:number,returned:number,net:number}[],
  trend:Period[],estimated:number
}
const tabs=['Спрос и ABC','Закупки','Без отгрузок','Списания','Поставщики','Склады']
const rub=(v:number)=>Number(v).toLocaleString('ru-RU',{style:'currency',currency:'RUB',maximumFractionDigits:2})
const num=(v:number|null)=>v==null?'—':Number(v).toLocaleString('ru-RU',{maximumFractionDigits:6})
const date=(v:string)=>v.split('-').reverse().join('.')
const sum=(items:Item[],key:'value'|'order'|'budget'|'loss'|'sales')=>items.reduce((s,r)=>s+Number(r[key]),0)
const localDay=(offset=0)=>{
  const d=new Date(Date.now()+offset*86400000+3*3600000)
  return d.toISOString().slice(0,10)
}
const series=[['incoming','Закупки'],['outgoing','Отгрузки'],['loss','Списания']] as const

function Trend({data}:{data:Data}){
  const [picked,pick]=useState<number>()
  const i=picked??data.trend.length-1
  const selected=data.trend[i]
  const max=Math.max(1,...data.trend.flatMap(p=>series.map(([k])=>Math.abs(p[k]))))
  const negative=data.trend.some(p=>series.some(([k])=>p[k]<0))
  const baseline=negative?50:0
  return <section className="panel trend">
    <h2>Движение по себестоимости</h2>
    <p>{date(selected.date)} · интервал до {data.bucket} дн. · с учётом возвратов</p>
    <div className="legend">{series.map(([k,label])=><span key={k}><i className={k}/>{label} {rub(selected[k])}</span>)}</div>
    <div className="plot">
      {data.trend.map((p,j)=><button type="button" key={p.date} onMouseEnter={()=>pick(j)} onFocus={()=>pick(j)} onClick={()=>pick(j)}
        aria-label={date(p.date)} aria-pressed={i===j}>
        {series.map(([k])=>{
          const h=Math.abs(p[k])/max*(100-baseline)
          return <span key={k}><i className={k} style={{height:h+'%',bottom:(p[k]<0?baseline-h:baseline)+'%'}}/></span>
        })}
      </button>)}
      <div className="axis" style={{bottom:baseline+'%'}}/>
      {!data.trend.some(p=>series.some(([k])=>p[k]!==0))&&<em>Нет оборота за период</em>}
    </div>
    <div className="range"><span>{date(data.start)}</span><span>{date(data.end)}</span></div>
  </section>
}

function exportRows(name:string,headers:string[],rows:string[][]){
  const escape=(s:string)=>'"'+s.replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"'
  const csv=[headers,...rows].map(row=>row.map(escape).join(';')).join('\r\n')
  const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}))
  const a=document.createElement('a')
  a.href=url;a.download=name+'.csv';a.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}

export function Analytics({token,products}:{token:string,products:{sku:string}[]}){
  const [filters,setFilters]=useState({date_from:localDay(-29),date_to:localDay(),category:'',lead:'7',cover:'14',idle:'90'})
  const [request,apply]=useState(filters)
  const [data,setData]=useState<Data>()
  const [error,setError]=useState('')
  const [tab,select]=useState(0)
  const [query,search]=useState('')
  const [group,abc]=useState('')
  const [ranking,rank]=useState('sales')
  useEffect(()=>{
    const controller=new AbortController()
    setData(undefined);setError('')
    fetch('/api/analytics?'+new URLSearchParams(request),{
      headers:{Authorization:'Bearer '+token},signal:controller.signal
    }).then(async r=>{
      const d=await r.json()
      if(!r.ok)throw Error(typeof d.detail==='string'?d.detail:'Проверьте параметры расчёта')
      if(!controller.signal.aborted)setData(d)
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message)})
    return ()=>controller.abort()
  },[token,request])
  function field(key:'date_from'|'date_to'|'lead'|'cover'|'idle',label:string){
    const isDate=key.startsWith('date')
    return <label>{label}<input required type={isDate?'date':'number'} value={filters[key]}
      min={isDate?'1900-01-01':key==='lead'?0:1} max={isDate?localDay():key==='idle'?3650:365}
      onChange={e=>setFilters({...filters,[key]:e.target.value})}/></label>
  }
  const items=data?.rows||[]
  const activeSkus=new Set(products.map(p=>p.sku))
  const orders=[...items].sort((a,b)=>Number(b.urgent)-Number(a.urgent)||Number(b.order>0)-Number(a.order>0)||b.budget-a.budget)
  const still=items.filter(x=>x.stagnant).sort((a,b)=>b.value-a.value)
  const losses=items.filter(x=>x.written>0).sort((a,b)=>b.loss-a.loss)
  const demand=items.filter(x=>!group||x.abc===group)
  if(ranking==='daily')demand.sort((a,b)=>b.daily-a.daily)
  if(ranking==='turnover')demand.sort((a,b)=>(b.turnover??-1)-(a.turnover??-1))
  const visible=([demand,orders,still,losses][tab]||[]).filter(r=>
    (r.name+' '+r.sku).toLowerCase().includes(query.trim().toLowerCase()))
  const headers=[
    ['ABC','Доля','Отгрузки, нетто','Спрос','В день','Средний остаток','Оборотов'],
    ['К закупке','Бюджет','Хватит, дн.','Исчерпание','Остаток','Резерв','Свободно','Заказано','Минимум'],
    ['Последняя отгрузка','Дней простоя','Остаток','Стоимость'],
    ['Количество','Потери'],
    ['Поставщик','Строк поставок','Получено','Возвращено','Итого'],
    ['Склад','Стоимость запасов']
  ][tab]
  const columns=tab<4?['Артикул','Товар','Ед.',...headers]:headers
  const rows=tab===4?(data?.suppliers||[]).map(r=>[r.name,num(r.receipts),rub(r.received),rub(r.returned),rub(r.net)]):
    tab===5?(data?.warehouses||[]).map(r=>[r.name,rub(r.value)]):
    visible.map(r=>[r.sku,r.name,r.unit,...[
      [r.abc,num(r.share)+'%',rub(r.sales),num(r.demand),num(r.daily),num(r.average),num(r.turnover)],
      [num(r.order),rub(r.budget),num(r.remaining),r.depletion?date(r.depletion):'—',num(r.stock),num(r.reserved),num(r.free),num(r.pending),num(r.minimum)],
      [r.last?date(r.last):'Не было',num(r.inactive),num(r.stock),rub(r.value)],
      [num(r.written),rub(r.loss)]
    ][tab]])
  return <div className="security insights">
    <h1>Аналитика запасов</h1>
    <form className="panel controls" onSubmit={e=>{e.preventDefault();apply({...filters})}}>
      {field('date_from','С даты')}{field('date_to','По дату')}
      <label>Категория<select value={filters.category} onChange={e=>setFilters({...filters,category:e.target.value})}>
        <option value="">Все категории</option>{(data?.categories||[filters.category]).filter(Boolean).map(c=><option key={c}>{c}</option>)}
      </select></label>
      {field('lead','Поставка, дн.')}{field('cover','Запас, дн.')}{field('idle','Простой, дн.')}
      <button className="primary"><RefreshCw size={14}/>Рассчитать</button>
    </form>
    {error&&<div className="sec-error">{error}</div>}
    {!data&&!error&&<p>Расчёт показателей…</p>}
    {data&&<>
      <p>{request.category||'Все категории'} · Обороты за {date(data.start)} — {date(data.end)} · Запасы и прогноз на {date(data.today)}</p>
      <section className="insight-cards">
        {[
          ['Запасы',rub(sum(items,'value')),items.length+' позиций',5],
          ['Закупки',rub(sum(orders,'budget')),orders.filter(x=>x.urgent).length+' срочных позиций',1],
          ['Без отгрузок',rub(sum(still,'value')),request.idle+' дн. и более',2],
          ['Потери',rub(sum(items,'loss')),losses.length+' позиций списано',3]
        ].map(([label,value,note,id])=><button className="panel" key={label} onClick={()=>{select(Number(id));search('')}}>
          {label}<strong>{value}</strong><small>{note}</small>
        </button>)}
      </section>
      <div className="insight-charts"><Trend data={data}/><StockMix items={items.filter(r=>activeSkus.has(r.sku))}/></div>
      {items.some(x=>x.sales>0)&&<>
        <section className="panel">
          <h2>Лидеры по сумме отгрузок</h2>
          {items.filter(x=>x.sales>0).slice(0,5).map(x=><div key={x.sku} className="leader">
            <div className="range"><span title={x.sku}>{x.name}</span><b>{rub(x.sales)}</b></div>
            <div><i style={{width:100*x.sales/items[0].sales+'%'}}/></div>
          </div>)}
          {!items.some(x=>x.sales>0)&&<p>Нет положительных отгрузок за период</p>}
        </section>
      </>}
      <nav>{tabs.map((name,i)=><button key={name} aria-pressed={tab===i} onClick={()=>{select(i);search('')}}>{name}</button>)}</nav>
      <section className="panel">
        <div className="sec-actions">
          {tab<4&&<input type="search" value={query} placeholder="Артикул или товар" onChange={e=>search(e.target.value)}/>}
          {tab===0&&<>
            <select aria-label="Группа ABC" value={group} onChange={e=>abc(e.target.value)}><option value="">Все группы</option>
              {['A','B','C','—'].map(v=><option key={v}>{v}</option>)}</select>
            <select aria-label="Сортировка" value={ranking} onChange={e=>rank(e.target.value)}>
              <option value="sales">По сумме отгрузок</option><option value="daily">По спросу в день</option><option value="turnover">По оборачиваемости</option>
            </select></>}
          <button className="filter" disabled={!rows.length} onClick={()=>exportRows(tabs[tab]+' '+data.start+' '+data.end,columns,rows)}><Download size={14}/>Скачать CSV</button>
        </div>
        {tab===1&&<p>Выделены срочные позиции. Расчёт на {request.lead} дн. поставки и {request.cover} дн. запаса. Срок покрытия рассчитан по свободному остатку до поступлений.</p>}
        {data.estimated>0&&tab===0&&<p>Для {data.estimated} движений без сохранённой цены продажи использована текущая цена карточки.</p>}
        <div className="table-wrap"><table><thead><tr>{columns.map(h=><th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((row,i)=><tr key={i} className={tab===1&&visible[i].urgent?'urgent':''}>
            {row.map((v,j)=><td key={j}>{v}</td>)}
          </tr>)}</tbody></table></div>
        {!rows.length&&<p>Нет данных по выбранным условиям.</p>}
      </section>
      <details className="panel"><summary>Как рассчитаны показатели</summary>
        <p>Период включает обе даты по Москве. Учитываются проведённые операции без отменённых и заменённых версий. Стоимость запасов и списаний рассчитана по скользящей средней закупочной цене товара по всем складам.</p>
        <p>Спрос — отгрузки минус возвраты покупателей в единицах товара. Средний остаток — среднее остатков на конец дня. Обороты — положительный спрос / средний остаток. Прочерк означает, что показатель не определён.</p>
        <p>ABC по положительной сумме отгрузок за вычетом возвратов. До 80% — A, до 95% — B, далее C. Граница определяется накопленной долей до добавления позиции. Нулевые и отрицательные суммы исключены.</p>
        <p>Простой отсчитывается от последней отгрузки или первого поступления. Это признак для проверки неликвидов. Списания и перемещения спрос не увеличивают.</p>
        <p>К закупке — расход в день × (поставка + запас) + минимум − свободный остаток − невыполненные заказы поставщикам. Округление вверх. Бюджет рассчитан по закупочной цене карточки. Срочно — к концу срока поставки ожидается остаток на уровне минимума или ниже. Сроки прихода открытых заказов и годность партий не прогнозируются.</p>
      </details>
    </>}
  </div>
}
