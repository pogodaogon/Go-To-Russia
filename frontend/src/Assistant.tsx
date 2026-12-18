import {estimate,coverage,localDay,horizon as parseDays,workdays} from './forecastMath'
import {useCalendar} from './Calendar'
import {TankForecast,isTank,tankQuery,type ForecastProps} from './TankForecast'
import {useState} from 'react'
import {Sparkles,Send} from 'lucide-react'
import type {Product,MovementRow,ExpiryBatch} from './ui'
import {stamp} from './timeline'
import './assistant.css'

type Props=ForecastProps & {products:Product[],moves:MovementRow[],holds:{product_id:number,status:string,quantity:number}[],
  batches:ExpiryBatch[],online:boolean,refresh:()=>Promise<void>,go:(name:string,sku:string)=>void}
const examples=['На сколько дней хватит щёлочи, кислоты и воды?','Что закупить на 7 дней?','Что заканчивается?','Какие партии истекают?','Что в резерве?','Покажи остатки']
const norm=(s:string)=>s.toLowerCase().replace(/ё/g,'е').trim()
const fmt=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:3})
function answer(question:string,{products,moves,holds,batches}:Props,week:number){
  const q=norm(question)
  const days=parseDays(q,tankQuery(q)?14:7)
  const mode=/хватит|хватать|сколько дней|исчерпа/.test(q)?'duration':
    /закуп|купить|заказ|прогноз|пополн|поставщик/.test(q)?'buy':
    /срок|истек|годност|просроч/.test(q)?'expiry':/резерв|заброни/.test(q)?'hold':
    /мало|миним|заканч|дефицит|критич/.test(q)?'low':'stock'
  const tokens=q.split(/[\s,?!.:;]+/).filter(Boolean)
  const exact=products.filter(p=>tokens.includes(norm(p.sku))||!!p.barcode&&tokens.includes(norm(p.barcode)))
  const stem=(word:string)=>word.replace(/ок$/,'к').replace(/(ами|ями|ов|ев|ей|ом|ой|ах|ях|ую|ы|а|и|у|е|я|ь)$/,'')
  const found=exact.length?exact:products.filter(p=>q.includes(norm(p.name))||
    norm(p.name).split(/\s+/).some(w=>tokens.some(t=>t.length>=3&&stem(t)===stem(w))))
  const general=/цистерн|всех|все товары/.test(q)||!tokens.some(t=>!/^(что|мне|нам|нужно|надо|необходимо|сколько|каки[ех]|на|в|у|и|по|для|из|когда|где|есть|дней|день|дня|сутки|покажи|какого|за|хватит|две|три|два|одну|четыре|\d+|годност.*|товар.*|недел.*|месяц.*|поставщик.*|склад.*|закуп.*|купить|заказ.*|прогноз.*|пополн.*|остат.*|налич.*|заканч.*|парт.*|истека.*|срок.*|резерв.*|миним.*|дефицит.*|просроч.*|критич.*)$/.test(t))
  const selected=found.length?found:general?products:[]
  const target=selected.filter(p=>!/цистерн/.test(q)||isTank(p))
  const today=localDay(new Date())
  const groups=new Map<string,MovementRow[]>()
  for(const m of moves){
    if(!groups.has(m.sku))groups.set(m.sku,[])
    groups.get(m.sku)!.push(m)
  }
  const rows=target.map(p=>{
    const hold=holds.reduce((n,h)=>h.product_id===p.id&&h.status==='active'?n+Number(h.quantity):n,0)
    const free=p.quantity-hold
    const history=groups.get(p.sku)||[]
    const first=history.reduce((d,m)=>Math.min(d,localDay(stamp(m.created_at))),today)
    const period=history.filter(m=>localDay(stamp(m.created_at))>=today-29&&stamp(m.created_at).getTime()<=Date.now())
    const sales=period.filter(m=>m.kind==='shipment')
    const sold=period.reduce((n,m)=>n+(m.kind==='shipment'?Number(m.quantity):m.kind==='customer_return'?-Number(m.quantity):0),0)
    const stats=estimate(first,sales.map(m=>localDay(stamp(m.created_at))),sold,week,today)
    const reversed=period.some(m=>m.kind==='reversal')
    const rate=reversed?0:stats.rate
    const info=(reversed?'Есть сторно · нужна сверка':stats.quality)+' · рабочих дней '+stats.span+', дней отгрузки '+stats.active
    const step=['шт.','упак.','шт','упак'].includes(p.unit)?1:1000
    const need=Math.ceil(Math.max(0,p.minimum_quantity+rate*workdays(today,days,week)-free)*step-1e-8)/step
    const lots=batches.filter(b=>b.sku===p.sku)
    const detail=mode==='duration'?(free<=0?'Нет свободного остатка':rate?'Хватит на '+coverage(today,free,rate,week)+' полн. дн.':'Срок не определён')+' · '+info:
      mode==='buy'?(rate?'К закупке '+fmt(need)+' '+p.unit:need?'До минимума не хватает '+fmt(need)+' '+p.unit:'Прогноз недоступен')+' · '+info:
      mode==='expiry'?lots.map(b=>b.batch_number+' · '+b.expires_at+' · '+fmt(Number(b.quantity))+' '+p.unit).join(' / '):'Минимум '+fmt(p.minimum_quantity)+' '+p.unit
    const show=mode==='buy'||mode==='duration'?true:mode==='expiry'?lots.length:mode==='hold'?hold>0:mode==='low'?free<=p.minimum_quantity:true
    return {p,hold,free,detail,show}
  }).filter(r=>r.show).sort((a,b)=>a.free-b.free)
  const heading={duration:'На сколько хватит запасов',buy:'Закупка на '+days+' дн.',expiry:'Просроченные партии и сроки до 30 дней',hold:'Активные резервы',low:'Свободный остаток на минимуме или ниже',stock:'Остатки'}[mode]
  return {rows,heading,mode,days,selected,scope:found.length?'По совпадению с запросом':target.length?'По запросу':'Товар не найден'}
}

export function Assistant(props:Props){
  const [input,setInput]=useState(''),[question,ask]=useState(examples[1])
  const {week,calendar}=useCalendar(props.account)
  const {rows,heading,mode,scope,days:horizon,selected}=answer(question,props,week)
  const planning=mode==='buy'||mode==='duration'
  const forecast=planning&&selected.some(isTank)
  const visible=rows.filter(r=>!forecast||!isTank(r.p))
  const valid=Number.isInteger(horizon)&&horizon>=1&&horizon<=365
  return <div className="nx-advisor">
    <div className="welcome"><div><div className="eyebrow">NEXORA</div><h1>Помощник</h1>
      <p>Спросите об остатках или добавьте к вопросу название, артикул или штрихкод.</p></div>
      <button className="filter" onClick={props.refresh}>Обновить</button></div>
    <section className="panel">
      <form onSubmit={e=>{e.preventDefault();if(input.trim())ask(input.trim())}}>
        <Sparkles/><input aria-label="Вопрос помощнику" value={input} onChange={e=>setInput(e.target.value)} placeholder="Что закупить на 14 дней?"/>
        <button className="primary" disabled={!input.trim()} title="Спросить"><Send size={17}/></button>
      </form>
      <div className="nx-prompts">{examples.map(q=><button key={q} className="filter" onClick={()=>{ask(q);setInput(q)}}>{q}</button>)}</div>
      {!props.online?<p role="alert">Нет связи. Обновите данные для расчёта.</p>:<div aria-live="polite">
        <p>{question}</p>
        {planning&&calendar}
        {planning&&!valid&&<p role="alert">Укажите срок от 1 до 365 дней.</p>}
        {forecast&&valid&&<TankForecast {...props} products={selected} schedule={week} question={question} horizon={horizon}/>}
        {(!planning||valid)&&(!forecast||visible.length>0)&&<><h2>{heading} · {visible.length}</h2><p>{scope}</p>
        {planning&&<p>Для обычных товаров учитываются отгрузки за вычетом возвратов за последние 30 дней. Минимум для оценки — 7 рабочих дней наблюдений и 3 дня отгрузки. Праздники не учитываются.</p>}
        {!visible.length&&<p>Нет подходящих позиций. Уточните артикул или выберите вопрос выше.</p>}
        {visible.map(({p,hold,free,detail})=><button className="nx-answer" key={p.id} onClick={()=>props.go('Товары',p.sku)}>
          <b>{p.name} · {p.sku} ↗</b><span>{detail}</span>
          <small>Всего {fmt(p.quantity)} · резерв {fmt(hold)} · свободно {fmt(free)} {p.unit}</small>
        </button>)}</>}
      </div>}
    </section>
  </div>
}
