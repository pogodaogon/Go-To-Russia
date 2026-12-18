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
function answer(question:string,{products,moves,holds,batches}:Props){
  const q=norm(question)
  const days=Math.min(365,Math.max(1,Number(q.match(/(\d+)\s*(?:дн|ден)/)?.[1]||(q.includes('месяц')?30:7))))
  const buy=/закуп|купить|заказ|хватит|прогноз|пополн|заказать/.test(q)
  const mode=buy?'buy':/срок|истек|годност|просроч/.test(q)?'expiry':/резерв|заброни/.test(q)?'hold':/мало|миним|заканч|дефицит|критич/.test(q)?'low':'stock'
  const tokens=q.split(/[\s,?!]+/).filter(Boolean)
  const found=products.filter(p=>tokens.includes(norm(p.sku))||!!p.barcode&&tokens.includes(norm(p.barcode))||
    q.includes(norm(p.name))||tokens.some(t=>t.length>=4&&norm(p.name).includes(t)))
  const generic=/остат|налич|товар|склад|сколько/.test(q)
  const sales=new Map<string,number>(),reserved=new Map<number,number>()
  const cutoff=Date.now()-30*86400000
  for(const m of moves)if(m.kind==='shipment'&&stamp(m.created_at).getTime()>=cutoff)
    sales.set(m.sku,(sales.get(m.sku)||0)+Number(m.quantity))
  for(const h of holds)if(h.status==='active')reserved.set(h.product_id,(reserved.get(h.product_id)||0)+Number(h.quantity))
  const rows=(found.length?found:products).map(p=>{
    const hold=reserved.get(p.id)||0,free=p.quantity-hold
    const sold=sales.get(p.sku)||0
    const step=['шт.','упак.','шт','упак'].includes(p.unit)?1:1000
    const need=Math.ceil(Math.max(0,p.minimum_quantity+sold*days/30-free)*step-1e-8)/step
    const lots=batches.filter(b=>b.sku===p.sku)
    const detail=mode==='buy'?'К закупке '+fmt(need)+' '+p.unit+' · минимум '+fmt(p.minimum_quantity)+' · '+(sold?'отгружено за 30 дней '+fmt(sold):'нет отгрузок, учтён только минимум'):
      mode==='expiry'?lots.map(b=>b.batch_number+' · '+b.expires_at+' · '+fmt(Number(b.quantity))+' '+p.unit).join(' / '):'Минимум '+fmt(p.minimum_quantity)+' '+p.unit
    const show=mode==='buy'?need>0:mode==='expiry'?lots.length:mode==='hold'?hold>0:mode==='low'?free<=p.minimum_quantity:generic||found.length
    return {p,hold,free,detail,show,need}
  }).filter(r=>r.show).sort((a,b)=>a.free-b.free)
  const heading={buy:'Закупка на '+days+' дн.',expiry:'Просроченные партии и сроки до 30 дней',hold:'Активные резервы',low:'Свободный остаток на минимуме или ниже',stock:'Остатки'}[mode]
  return {rows,heading,mode,scope:found.length?'По совпадению с запросом':'Все товары'}
}

export function Assistant(props:Props){
  const [input,setInput]=useState(''),[question,ask]=useState(examples[1])
  const {rows,heading,mode,scope}=answer(question,props)
  const specific=tankQuery(question)
  const forecast=props.products.some(isTank)&&(specific||mode==='buy'&&scope==='Все товары')
  const visible=rows.filter(r=>!forecast||!isTank(r.p))
  const horizon=Number(question.match(/(\d+)\s*(?:дн|ден)/i)?.[1]||(specific?14:7))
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
        {forecast&&<TankForecast {...props} question={question} horizon={horizon}/>}
        {(!forecast||!specific&&visible.length>0)&&<><h2>{heading} · {visible.length}</h2><p>{scope}</p>
        {mode==='buy'&&<p>Минимум + средние суточные отгрузки за 30 дней × дни − свободный остаток. Оценка по валовым отгрузкам без вычета возвратов и сторно. При короткой истории прогноз может быть занижен.</p>}
        {!visible.length&&<p>Нет подходящих позиций. Уточните артикул или выберите вопрос выше.</p>}
        {visible.map(({p,hold,free,detail})=><button className="nx-answer" key={p.id} onClick={()=>props.go('Товары',p.sku)}>
          <b>{p.name} · {p.sku} ↗</b><span>{detail}</span>
          <small>Всего {fmt(p.quantity)} · резерв {fmt(hold)} · свободно {fmt(free)} {p.unit}</small>
        </button>)}</>}
      </div>}
    </section>
  </div>
}
