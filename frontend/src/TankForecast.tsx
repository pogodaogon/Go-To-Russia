import {Projection} from './VisualCharts'
import {StockBar} from './StockVisuals'
import {coverage,estimate,localDay,workdays} from './forecastMath'
import {useCalendar} from './Calendar'
import {useEffect,useState} from 'react'
import type {Product,MovementRow,Counterparty} from './ui'
import {stamp} from './timeline'
import './forecast.css'

const tanks=[
  {sku:'NX-ALK',pattern:/щелоч|nx-alk/,inn:'0268008010'},
  {sku:'NX-ACID',pattern:/кислот|nx-acid/,inn:'0268008010'},
  {sku:'NX-WATER',pattern:/\bwater\b|(?:^|[^а-я])вод(?:а|ы|у|е|ой|ою)?(?:$|[^а-я])|nx-water/,inn:'1657119212'}
]
export const isTank=(p:Product)=>p.unit==='л'&&tanks.some(t=>t.sku===p.sku)
export function tankQuery(text:string){
  const q=text.toLowerCase().replace(/ё/g,'е')
  return /цистерн/.test(q)||tanks.some(t=>t.pattern.test(q))
}
type Order={status:string,completed_at:string,materials:{product_id:number,consumed_quantity:number}[]}
type Incoming={status:string,product_id:number,remaining:number,unit:string}
export type ForecastProps={products:Product[],moves:MovementRow[],parties:Counterparty[],token:string,warehouse:boolean,
  online:boolean,account:string,holds:{product_id:number,status:string,quantity:number}[]}
const fmt=(n:number)=>n.toLocaleString('ru-RU',{maximumFractionDigits:3})
const date=(days:number)=>{
  if(days>36500)return 'более 100 лет'
  const d=new Date()
  d.setDate(d.getDate()+days)
  return d.toLocaleDateString('ru-RU')
}
const round=(n:number)=>Math.round(n*1000)/1000

export function TankForecast({products,moves,parties,token,warehouse,online,account,holds,question='',horizon=14,schedule}:ForecastProps&{question?:string,horizon?:number,schedule?:number}){
  const {week:localWeek,calendar}=useCalendar(account)
  const week=schedule??localWeek
  const [data,setData]=useState<{orders:Order[],incoming:Incoming[],source:MovementRow[]}>()
  const [failed,fail]=useState(false)
  const [settings,setSettings]=useState<Record<string,string>>({})
  const [days,setDays]=useState(String(horizon))
  useEffect(()=>setDays(String(horizon)),[horizon,question])
  const prefix='nx-forecast:'+account+':'
  function field(key:string){
    return {value:settings[key]??sessionStorage.getItem(prefix+key)??'',onChange:(e:React.ChangeEvent<HTMLInputElement>)=>{
      const v=e.target.value
      setSettings(prev=>({...prev,[key]:v}));sessionStorage.setItem(prefix+key,v)
    }}
  }
  useEffect(()=>{
    if(!warehouse||!online)return
    const controller=new AbortController()
    fail(false)
    Promise.all(['orders','expected-receipts'].map(async path=>{
      const r=await fetch('/api/production/'+path,{headers:{Authorization:'Bearer '+token},signal:controller.signal})
      if(!r.ok)throw Error()
      return r.json()
    })).then(([orders,incoming])=>{if(!controller.signal.aborted)setData({orders,incoming,source:moves})})
      .catch(()=>{if(!controller.signal.aborted)fail(true)})
    return ()=>controller.abort()
  },[moves,token,online,warehouse])
  if(!online||!products.some(isTank))return null
  const matching=tanks.filter(t=>t.pattern.test(question.toLowerCase().replace(/ё/g,'е')))
  const horizonOK=Number.isInteger(+days)&&+days>=1&&+days<=365
  const ready=warehouse&&!failed&&data?.source===moves
  const today=localDay(new Date())
  const recent=(s:string)=>localDay(stamp(s))>=today-29&&stamp(s).getTime()<=Date.now()
  return <section className="forecast">
    <div className="forecast-head"><h2>Прогноз по цистернам</h2>
      {!schedule&&calendar}<label>Запас после поставки, дней<input type="number" min="1" max="365" value={days} onChange={e=>setDays(e.target.value)}/></label>
    </div>
    {!horizonOK&&<p role="alert">Укажите от 1 до 365 полных дней.</p>}
    <p>Расход за рабочий день, сроки в календарных днях. Для прогноза нужны 7 рабочих дней наблюдений и 3 дня расхода за последние 30 дней. Праздники не учитываются. Ручные значения действуют в этой вкладке и не меняют склад.</p>
    {!ready&&<p>{!warehouse?'Нет доступа к производственным данным. Доступен ручной расчёт.':failed?'Не удалось загрузить производство и ожидаемые приёмки. Доступен ручной расчёт.':'Обновление данных…'}</p>}
    <div className="forecast-grid">{(matching.length?matching:tanks).map(t=>{
      const p=products.find(x=>x.sku===t.sku&&isTank(x))
      if(!p)return null
      const reserved=holds.reduce((n,h)=>h.product_id===p.id&&h.status==='active'?n+Number(h.quantity):n,0)
      const free=Math.max(0,round(p.quantity-reserved))
      const minimum=Number(p.minimum_quantity||0)
      const events=moves.filter(m=>m.sku===t.sku)
      const period=events.filter(m=>recent(m.created_at))
      const out=period.reduce((n,m)=>n+(['shipment','writeoff'].includes(m.kind)?Number(m.quantity):m.kind==='customer_return'?-Number(m.quantity):0),0)
      const completed=ready?data.orders.filter(o=>o.status==='completed'&&recent(o.completed_at)&&
        o.materials.some(m=>m.product_id===p.id&&Number(m.consumed_quantity)>0)):[]
      const used=completed.flatMap(o=>o.materials).reduce((n,m)=>m.product_id===p.id?n+Number(m.consumed_quantity):n,0)
      const pending=ready?data.incoming.reduce((n,r)=>r.status==='open'&&r.product_id===p.id&&r.unit==='л'?n+Number(r.remaining):n,0):0
      const reversed=period.some(m=>m.kind==='reversal')
      const dates=period.filter(m=>['shipment','writeoff'].includes(m.kind)).map(m=>localDay(stamp(m.created_at)))
        .concat(completed.map(o=>localDay(stamp(o.completed_at))))
      const first=events.reduce((d,m)=>Math.min(d,localDay(stamp(m.created_at))),today)
      const stats=estimate(first,dates,used+Math.max(0,out),week,today)
      const average=ready&&!reversed?stats.rate:0
      const rateInput=field(t.sku+'-daily'),leadInput=field(t.sku+'-lead')
      const manual=rateInput.value!==''
      const rate=manual?Number(rateInput.value):average
      const valid=rate>0&&Number.isFinite(rate)&&(!manual||rate===round(rate))
      const lead=Number(leadInput.value)
      const leadOK=leadInput.value!==''&&Number.isInteger(lead)&&lead>=0&&lead<=365
      const full=valid?coverage(today,free,rate,week):0
      const untilMin=valid?coverage(today,free-minimum,rate,week):0
      const orderIn=Math.max(0,untilMin-lead)
      const arrival=orderIn+lead
      const before=rate*workdays(today,arrival,week)
      const projected=Math.max(0,free-before)
      const need=Math.max(0,Math.ceil((minimum+rate*workdays(today+arrival,+days,week)-projected)*1000-1e-7)/1000)
      const suppliers=parties.filter(c=>c.kind==='supplier'||c.kind==='both')
      const last=events.filter(m=>m.kind==='receipt'&&suppliers.some(s=>s.id===m.counterparty_id)).sort((a,b)=>b.id-a.id)[0]
      const supplier=last?suppliers.find(s=>s.id===last.counterparty_id):suppliers.find(s=>s.inn===t.inn)
      return <article key={t.sku}>
        <h3>{p.name}</h3>
        <p>Свободно {fmt(free)} л · резерв {fmt(reserved)} л · минимум {fmt(minimum)} л</p>
        <StockBar free={free} reserved={reserved}/>
        <div className="forecast-fields">
          <label>Литров в рабочий день<input aria-label={p.name+' расход'} type="number" step="0.001" min="0.001" placeholder={average>0?fmt(average):'Расход'} {...rateInput}/></label>
          <label>Доставка, дней<input aria-label={p.name+' доставка'} type="number" min="0" max="365" placeholder="Срок" {...leadInput}/></label>
        </div>
        {ready&&<p>{stats.quality} · рабочих дней {stats.span}, дней расхода {stats.active}<br/>За 30 дней · производство {fmt(used)} л, отгрузки за вычетом возвратов и списания {fmt(out)} л</p>}
        {reversed&&<p>Есть сторно. Проверьте движения и задайте расход вручную.</p>}
        {!valid?<p>{manual?'Введите положительный расход до трёх знаков после запятой.':'Недостаточно данных. Укажите расход в литрах за сутки.'}</p>:<>
          <strong>{free===0?'Запас исчерпан':full===0?'Менее суток':'Хватит на '+full+' полн. дн.'}</strong>
          <p>{manual?'По плану':'По истории'} · {fmt(rate)} л/раб. день<br/>До минимума · {untilMin===0?'сегодня':date(untilMin)}</p>
          {horizonOK&&<Projection free={free} rate={rate} minimum={minimum} week={week} arrival={leadOK?arrival:null} need={need} days={+days}/>}
          {!leadOK?<p>Для даты и объёма заказа укажите срок доставки от 0 до 365 дней.</p>:horizonOK&&<>
            <strong>Заказать {orderIn===0?'сегодня':'до '+date(orderIn)} · {fmt(need)} л</strong>
            <p>Получение {date(arrival)} · к этому моменту останется {fmt(projected)} л.</p>
            {lead>untilMin&&<p className="forecast-alert">{before-free>0.000001?'До поставки не хватит '+fmt(before-free)+' л. Нужна более ранняя поставка.':'До поставки запас опустится ниже минимума.'}</p>}
          </>}
        </>}
        {pending>0&&<p className="forecast-alert">Ожидается {fmt(pending)} л без даты. Сверьте перед заказом, объём не вычтен.</p>}
        <b>{supplier?.name||'Поставщик не найден'}</b>
        {supplier&&<p>{last?'Последняя приёмка '+stamp(last.created_at).toLocaleDateString('ru-RU'):'Потенциальный поставщик · уточните марку и условия'}<br/>{[supplier.phone,supplier.email].filter(Boolean).join(' · ')}</p>}
      </article>
    })}</div>
    <p>Срок заказа равен числу полных дней до минимума за вычетом доставки. Объём покрывает выбранный период после получения и минимум за вычетом остатка на дату поставки. Расчёт начинается с первого движения в пределах окна наблюдения. Вместимость и условия поставщика проверьте отдельно.</p>
  </section>
}
