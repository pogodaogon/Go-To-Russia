import { Scanner, increment } from './Scanner'
import { useEffect, useState } from 'react'
import { ArrowLeft, FileText, Plus, Printer, Trash2 } from 'lucide-react'
import './documents.css'
import { parseOrder } from './order'
import { useMemo } from 'react'

const kinds = {
  receipt: 'Приходная накладная', shipment: 'Расходная накладная',
  transfer: 'Акт перемещения', writeoff: 'Акт списания',
  sales_order: 'Заказ покупателя', purchase_order: 'Заказ поставщику',
  inventory: 'Инвентаризационная ведомость',
  customer_return: 'Возврат от покупателя', supplier_return: 'Возврат поставщику',
}
type Kind = keyof typeof kinds
const nextKind: Partial<Record<Kind, Kind>> = {
  purchase_order: 'receipt', sales_order: 'shipment', receipt: 'supplier_return', shipment: 'customer_return',
}
type Line = {
  product_id: number, quantity: string, price: string, batch_number: string, expires_at: string | null,
  source_location_id: number | null, destination_location_id: number | null, serial_numbers: string[],
  reservation_id: number | null, basis_line?: number, name?: string, sku?: string, unit?: string,
  source?: string, destination?: string, expected?: string, difference?: string, note: string, amount?: string
}
type Form = {
  kind: Kind, date: string, reference: string, note: string, counterparty_id: number | null,
  lines: Line[], basis_id?: number, replaces_id?: number
}
type Doc = Form & {
  id: number, number: string, author: string, status: string, state: string, party?: string,
  version: number, total: string, history: {time: string, actor: string, action: string}[]
}
type Props = {
  online:boolean, revision:number,
  finance:boolean, role: string, token: string, device: string, refresh: () => Promise<void>,
  products: {id:number, name:string, sku:string, unit:string, quantity:number, barcode?:string|null, purchase_price:string, sale_price:string,
             track_serial?:boolean, track_expiry?:boolean}[],
  locations: {id:number,code:string}[], parties: {id:number,name:string,kind:string}[],
  reservations: {id:number,product_id:number,order_reference:string,quantity:number,status:string,is_production?:boolean}[]
}
const money = (value: string | number) => Number(value).toLocaleString('ru-RU', {style:'currency',currency:'RUB'})
const today = () => new Date().toLocaleDateString('sv-SE')
function lineCents(line:Line) {
  const thousandths = BigInt(Math.round(Number(line.quantity)*1000))
  const kopecks = BigInt(Math.round(Number(line.price)*100))
  return (thousandths*kopecks+500n)/1000n
}
const blank = (): Line => ({
  product_id:0, quantity:'1', price:'', source_location_id:null, destination_location_id:null,
  serial_numbers:[], reservation_id:null, batch_number:'', expires_at:null, note:'',
})
function fromBasis(doc:Doc, docs:Doc[]) {
  const posted = docs.filter(d=>d.basis_id===doc.id && d.status==='posted')
  return doc.lines.map((line,i)=>{
    const used = posted.flatMap(d=>d.lines.filter(r=>r.basis_line===i))
    const left = used.reduce((qty,r)=>qty-Math.round(Number(r.quantity)*1000),Math.round(Number(line.quantity)*1000))
    const taken = new Set(used.flatMap(r=>r.serial_numbers))
    return {...blank(),product_id:line.product_id,quantity:String(left/1000),price:line.price,
      basis_line:i, batch_number:line.batch_number, expires_at:line.expires_at,
      serial_numbers:line.serial_numbers.filter(s=>!taken.has(s)),
      source_location_id:line.destination_location_id, destination_location_id:line.source_location_id}
  }).filter(line=>Number(line.quantity)>0)
}

export function Documents({online,revision,finance,token,device,products,locations,parties,reservations,role,refresh}:Props){
  const [docs,setDocs]=useState<Doc[]>([])
  const [batchHistory,setBatchHistory]=useState<{id:number;product_id:number;batch_number:string}[]>([])
  useEffect(()=>{fetch('/api/batches?include_empty=true',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():[]).then(setBatchHistory).catch(()=>setBatchHistory([]))},[token,revision])
  const [selected,select]=useState<number>()
  const [form,setForm]=useState<Form>()
  const [query,search]=useState('')
  const [quick,toggleQuick]=useState(false)
  const [list,setList]=useState('')
  const [checking,setChecking]=useState(false)
  const [fromText,setFromText]=useState(false)
  const [copyStatus,setCopyStatus]=useState('')
  const {rows,issues}=useMemo(()=>parseOrder(list,products,reservations),[list,products,reservations])
  const short=rows.filter(r=>r.amount>r.available)
  const ready=rows.filter(r=>r.available>0)
  function prepareShipment(){
    if(!online||checking||!ready.length||issues.length||!writable('shipment'))return
    setFromText(true)
    select(undefined);setError('')
    setForm({kind:'shipment',date:today(),reference:'',note:'',counterparty_id:null,
      lines:ready.map(({product,amount,available})=>({...blank(),product_id:product.id,
        quantity:String(Math.min(amount,available)/1000),price:product.sale_price||'0'}))})
    toggleQuick(false)
    window.scrollTo(0,0)
  }
  const [status,filter]=useState('')
  const [kind,pick]=useState<Kind>(role==='sales'?'sales_order':'receipt')
  const [scanRow,setScanRow]=useState<Line>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const doc=docs.find(d=>d.id===selected)
  const writable=(k:Kind)=>['admin','manager','warehouse'].includes(role) ||
    (role==='sales' && ['sales_order','shipment','customer_return'].includes(k))
  async function api(path='',method='GET',body?:unknown){
    const res=await fetch('/api/documents'+path,{
      method,headers:{Authorization:'Bearer '+token,'X-Device-ID':device,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body),
    })
    if(!res.ok){
      const detail=(await res.json()).detail
      throw new Error(typeof detail==='string'?detail:'Проверьте заполнение полей и точность количества и цены.')
    }
    return res
  }
  async function load(){
    const result=await api()
    setDocs(await result.json())
  }
  async function run(task:()=>Promise<void>){
    setError('');setBusy(true)
    try{await task()}catch(e){setError(e instanceof Error?e.message:'Ошибка соединения')}
    finally{setBusy(false)}
  }
  useEffect(()=>{void run(load)},[token,revision])
  function open(id?:number){
    if(fromText){setFromText(false);toggleQuick(!id)}
    setError('');setForm(undefined);select(id)
    if(!id) void run(load)
  }
  function begin(k:Kind,base?:Doc,correction=false){
    setError('');select(undefined)
    setForm({kind:k,date:today(),counterparty_id:base?.counterparty_id??null,
      note:correction?base!.note:'',reference:correction?base!.reference:'',
      basis_id:correction?base!.basis_id:base?.id,replaces_id:correction?base!.id:undefined,
      lines:base?(correction?base.lines:fromBasis(base,docs)):[blank()]})
  }
  async function display(result:Response){
    const saved:Doc=await result.json()
    setDocs(previous=>[saved,...previous.filter(d=>d.id!==saved.id)])
    open(saved.id)
    await Promise.all([load(),refresh()])
  }
  async function save(){
    if(!form)return
    const path=doc?'/'+doc.id+'?version='+doc.version:''
    const payload=finance?form:{...form,lines:form.lines.map(({price,...fields})=>fields)}
    const saved=await api(path,doc?'PUT':'POST',payload)
    if(fromText){setList('');setCopyStatus('')}
    await display(saved)
  }
  function change(action:'post'|'cancel'){
    if(!doc)return
    const text=action==='cancel'?'Отменить':doc.replaces_id?'Провести исправление и сторнировать оригинал':'Провести'
    if(window.confirm(text+' · '+doc.number+'?')){
      void run(async()=>display(await api('/'+doc.id+'/'+action+'?version='+doc.version,'POST')))
    }
  }
  async function download(d:Doc){
    const url=URL.createObjectURL(await (await api('/'+d.id+'/pdf')).blob())
    const link=document.createElement('a')
    link.href=url;link.download=d.number+'.pdf';link.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),60000)
  }
  const alert=error&&<div role="alert" className="form-message">{error}</div>
  const back=<button className="filter" disabled={busy} onClick={()=>{
    if(!form||confirm('Закрыть форму без сохранения изменений?'))open(form?selected:undefined)
  }}><ArrowLeft size={15}/>{form&&doc?'К документу':'К реестру'}</button>
  const links=(item:Form)=><div className="doc-links">
    {docs.filter(d=>d.id===item.basis_id||d.id===item.replaces_id||
      (doc && !form && (d.basis_id===doc.id||d.replaces_id===doc.id))).map(d=>
      <button key={d.id} type="button" disabled={!!form||busy} onClick={()=>open(d.id)}>
        {item.replaces_id===d.id?'Исправление к':item.basis_id===d.id?'Основание':kinds[d.kind]} {d.number} · {d.state}
      </button>)}
  </div>

  if(form){
    const k=form.kind
    const incoming=['receipt','customer_return','transfer'].includes(k)
    const outgoing=['shipment','supplier_return','writeoff','transfer','inventory'].includes(k)
    const returned=k.endsWith('_return')
    const supplier=['purchase_order','receipt','supplier_return'].includes(k)
    const party=!['inventory','transfer','writeoff'].includes(k)
    const count=k==='inventory'
    const changeLine=(index:number,patch:Partial<Line>)=>setForm({...form,lines:form.lines.map((line,i)=>i===index?{...line,...patch}:line)})
    return <section className="docs">
      {back}<h1>{kinds[k]} · {doc?.number||'Новый документ'}</h1>{links(form)}
      <form onSubmit={e=>{e.preventDefault();void run(save)}}>
        <fieldset disabled={busy}>
          <div className="panel doc-fields">
            <label>Дата документа<input type="date" required value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
            <label>Внешний номер<input maxLength={100} value={form.reference} onChange={e=>setForm({...form,reference:e.target.value})}/></label>
            {party&&<label>{supplier?'Поставщик':'Покупатель'}<select disabled={!!form.basis_id} value={form.counterparty_id||''}
              onChange={e=>setForm({...form,counterparty_id:Number(e.target.value)||null})}>
              <option value="">Не указан</option>
              {parties.filter(p=>p.kind==='both'||p.kind===(supplier?'supplier':'customer')).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>}
            <label>Примечание<input placeholder="Например: Поставка по заказу" maxLength={500} value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
          </div>
          {!form.basis_id&&<Scanner products={products} locations={locations}
            onProduct={product=>{
              const matching=form.lines.filter(line=>line.product_id===product.id)
              if(matching.length>1)throw Error('Товар есть в нескольких строках. Уточните количество вручную.')
              if(matching.length){
                const row=matching[0]
                const updated={...row,quantity:increment(row.quantity)}
                setScanRow(updated)
                setForm({...form,lines:form.lines.map(item=>item===row?updated:item)})
                return
              }
              const price=['shipment','sales_order'].includes(k)?product.sale_price:product.purchase_price
              const line={...blank(),product_id:product.id,price:price||'0'}
              const empty=form.lines.findIndex(row=>!row.product_id)
              const added=empty<0?line:{...form.lines[empty],product_id:product.id,price:line.price,quantity:'1'}
              setScanRow(added)
              setForm({...form,lines:empty<0?[...form.lines,added]:form.lines.map((r,i)=>i===empty?added:r)})
            }}
            onLocation={incoming||outgoing?place=>{
              const target=scanRow&&form.lines.includes(scanRow)?scanRow:form.lines[form.lines.length-1]
              const dest=incoming&&(!outgoing||target.source_location_id)
              const updated={...target,...(dest?{destination_location_id:place.id}:{source_location_id:place.id})}
              setScanRow(updated)
              setForm({...form,lines:form.lines.map(item=>item===target?updated:item)})
            }:undefined}/>}
          {form.lines.map((r,i)=>{
            const product=products.find(p=>p.id===r.product_id)
            const address=(field:'source_location_id'|'destination_location_id',label:string)=><label>{label}
              <select value={r[field]||''} onChange={e=>changeLine(i,{[field]:Number(e.target.value)||null})}>
                <option value="">{count?'Весь остаток':k==='transfer'?'Выберите ячейку':'Автоматически'}</option>
                {locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}
              </select></label>
            const options=reservations.filter(a=>!a.is_production&&a.product_id===r.product_id&&(a.status==='active'||a.id===r.reservation_id))
            return <div key={i} className="panel doc-item">
              <div className="doc-bar"><b>Позиция {i+1}</b>
                {finance&&!count&&<span>{money(Number(lineCents(r))/100)}</span>}
                <button type="button" className="filter" aria-label="Удалить позицию" disabled={form.lines.length===1}
                  onClick={()=>setForm({...form,lines:form.lines.filter((_,idx)=>idx!==i)})}><Trash2 size={14}/></button>
              </div>
              <div className="doc-fields">
                <label className="doc-product">Товар<select required disabled={!!form.basis_id} value={r.product_id||''}
                  onChange={e=>{
                    const p=products.find(item=>item.id===Number(e.target.value))
                    changeLine(i,{...blank(),product_id:p?.id||0,price:p?String(['shipment','sales_order'].includes(k)?p.sale_price:p.purchase_price):''})
                  }}>
                  <option value="">Выберите товар</option>
                  {products.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}
                </select></label>
                <label>{count?'Факт':'Количество'} {product?.unit}<input required type="number" max="99999999999.999" step="0.001" min={count?0:0.001}
                  value={r.quantity} onChange={e=>changeLine(i,{quantity:e.target.value})}/></label>
                {finance&&!count&&<label>Цена, ₽<input type="number" required min="0" max="9999999999.99" step="0.01" disabled={returned} value={r.price}
                  onChange={e=>changeLine(i,{price:e.target.value})}/></label>}
                {outgoing&&address('source_location_id',count?'Ячейка':'Откуда')}
                {incoming&&address('destination_location_id','Куда')}
                {(returned||['receipt','shipment','writeoff'].includes(k))&&<>
                  <label>Партия<input list={'document-batches-'+i} placeholder="Выберите или введите номер" disabled={returned} maxLength={100} value={r.batch_number} onChange={e=>changeLine(i,{batch_number:e.target.value})}/><datalist id={'document-batches-'+i}>{batchHistory.filter(b=>b.product_id===r.product_id).map(b=><option key={b.id} value={b.batch_number}/>)}</datalist></label>
                  {k==='receipt'&&<label>Годен до<input type="date" value={r.expires_at||''} onChange={e=>changeLine(i,{expires_at:e.target.value||null})}/></label>}
                  {(product?.track_serial||r.serial_numbers.length>0)&&<label className="doc-product">Серийные номера
                    <textarea rows={2} placeholder="По одному в строке" value={r.serial_numbers.join('\n')}
                      onChange={e=>changeLine(i,{serial_numbers:e.target.value.split(/[\n,;]/)})}/></label>}
                </>}
                {k==='shipment'&&options.length>0&&<label>Резерв<select value={r.reservation_id||''} onChange={e=>changeLine(i,{reservation_id:Number(e.target.value)||null})}>
                  <option value="">Без резерва</option>{options.map(a=><option key={a.id} value={a.id}>{a.order_reference} · {a.quantity}</option>)}
                </select></label>}
                <label>Комментарий<input placeholder="Например: Пересчитано вручную" maxLength={500} value={r.note} onChange={e=>changeLine(i,{note:e.target.value})}/></label>
              </div>
            </div>
          })}
          {alert}
          <div className="doc-actions">
            {!form.basis_id&&<button type="button" className="filter" onClick={()=>setForm({...form,lines:[...form.lines,blank()]})}><Plus size={15}/>Добавить позицию</button>}
            {finance&&!count&&<b>Итого {money(Number(form.lines.reduce((a,r)=>a+lineCents(r),0n))/100)}</b>}
            <button type="submit" className="primary">Сохранить черновик</button>
          </div>
        </fieldset>
      </form>
    </section>
  }
  if(doc){
    const draft=doc.status==='draft'
    const posted=doc.status==='posted'
    const count=doc.kind==='inventory'
    const next=nextKind[doc.kind]
    return <section className="docs">
      <div className="doc-bar">{back}<button className="filter" disabled={busy} onClick={()=>run(()=>download(doc))}><Printer size={15}/>Скачать PDF для печати</button></div>
      <h1>{kinds[doc.kind]} № {doc.number}</h1>
      <div className="doc-bar"><span className={'doc-state '+doc.status}>{doc.state}</span>
        <span>{doc.date}</span><b>{doc.party}</b><span>Ответственный · {doc.author}</span>
        {doc.reference&&<span>Внешний № {doc.reference}</span>}
      </div>
      {links(doc)}{doc.note&&<p>{doc.note}</p>}
      <div className="panel table-wrap">
        <table><thead><tr><th>Товар</th><th>Адрес и партия</th><th>{count?'Факт':'Количество'}</th>
          {(count||finance)&&<><th>{count?'Учёт':'Цена'}</th><th>{count?'Разница':'Сумма'}</th></>}</tr></thead>
          <tbody>{doc.lines.map((r,i)=><tr key={i}>
            <td><b>{r.name}</b><small>{r.sku} {r.note}</small>{r.serial_numbers.length>0&&<small>С/н {r.serial_numbers.join(', ')}</small>}</td>
            <td>{[r.source,r.destination].filter(Boolean).join(' → ')||'—'}
              {r.batch_number&&<small>Партия {r.batch_number} {r.expires_at}</small>}
              {r.reservation_id&&<small>Резерв № {r.reservation_id}</small>}</td>
            <td>{r.quantity} {r.unit}</td>{(count||finance)&&<><td>{count?r.expected??'—':money(r.price)}</td><td>{count?r.difference??'—':money(r.amount!)}</td></>}
          </tr>)}</tbody>
        </table>
        {finance&&!count&&<div className="doc-total">Итого {money(doc.total)}</div>}
      </div>
      {alert}
      <div className="doc-actions">
        {writable(doc.kind)&&draft&&<>
          <button disabled={busy} className="primary" onClick={()=>change('post')}>{doc.replaces_id?'Провести исправление':'Провести'}</button>
          <button disabled={busy} className="filter" onClick={()=>setForm(doc)}>Редактировать</button>
        </>}
        {posted&&next&&writable(next)&&fromBasis(doc,docs).length>0&&
          <button disabled={busy} className="primary" onClick={()=>begin(next,doc)}>{kinds[next]}</button>}
        {posted&&writable(doc.kind)&&<button disabled={busy} className="filter" onClick={()=>begin(doc.kind,doc,true)}>Создать исправление</button>}
        {(posted||draft)&&writable(doc.kind)&&<button disabled={busy} className="filter danger" onClick={()=>change('cancel')}>{draft?'Отменить черновик':'Отменить проведение'}</button>}
      </div>
      <h2>История документа</h2>
      {doc.history.map((entry,i)=><div className="doc-event" key={i}>
        <span>{new Date(entry.time).toLocaleString('ru-RU')}</span><b>{entry.action}</b><span>{entry.actor}</span>
      </div>)}
    </section>
  }
  const visible=docs.filter(d=>(!status||d.status===status)&&
    [d.number,kinds[d.kind],d.reference,d.party,d.author,...d.lines.map(r=>r.sku+' '+r.name)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return <section className="docs">
    <div className="doc-bar"><h1>Документы</h1>
      {writable(kind)&&<><select aria-label="Вид нового документа" value={kind} onChange={e=>pick(e.target.value as Kind)}>
        {(Object.keys(kinds) as Kind[]).filter(k=>writable(k)&&!k.endsWith('_return')).map(k=><option key={k} value={k}>{kinds[k]}</option>)}
      </select>
      <button className="primary" disabled={busy} onClick={()=>begin(kind)}><Plus size={16}/>Создать</button></>}
      {writable('shipment')&&<button className="filter" disabled={busy} aria-expanded={quick}
        onClick={()=>{toggleQuick(!quick);setCopyStatus('');if(!quick){setChecking(true);void refresh().finally(()=>setChecking(false))}}}>Заказ из текста</button>}
    </div>
    {quick&&<section className="panel quick-order">
      <label>Список покупателя
        <textarea autoFocus rows={4} maxLength={100000} value={list}
          placeholder={'АРТ-001  3 шт.\nМолоко  2,5 л'}
          onChange={e=>{setList(e.target.value);setCopyStatus('')}}/>
      </label>
      <p>Вставьте две колонки из Excel или строки из сообщения. Сначала артикул, штрихкод или точное название, затем количество. Повторы суммируются.</p>
      {issues.length>0&&<div role="alert" className="form-message">{issues.slice(0,5).map(x=><div key={x}>{x}</div>)}{issues.length>5&&'Ещё ошибок · '+(issues.length-5)}</div>}
      {checking?<p role="status">Обновляем остатки…</p>:!online?<div role="alert" className="form-message">Нет связи. Закройте и снова откройте «Заказ из текста» для проверки остатков.</div>:!!rows.length&&<>
        <div className="table-wrap"><table><thead><tr><th>Товар</th><th>Заказано</th><th>Свободно</th><th>В накладную</th><th>Не хватает</th></tr></thead>
          <tbody>{rows.map(({product:p,amount,available,count})=><tr key={p.id}>
            <td>{p.name}<small>{p.sku}{count>1?' · объединено строк '+count:''}{p.track_serial||p.track_expiry?' · проверить партию или серии':''}</small></td>
            <td>{amount/1000} {p.unit}</td><td>{available/1000}</td>
            <td className="positive">{Math.min(available,amount)/1000}</td>
            <td className={amount>available?'negative':''}>{amount>available?(amount-available)/1000:'—'}</td>
          </tr>)}</tbody></table></div>
        <p>Свободный остаток по всем ячейкам за вычетом активных резервов. Проверьте ячейки, сроки и серии в накладной. Списание произойдёт при проведении.</p>
        <div className="doc-actions">
          <button className="primary" disabled={!!issues.length||!ready.length||busy} onClick={prepareShipment}>
            {short.length?'Отгрузить частично · открыть форму':'Открыть накладную'} · {ready.length}
          </button>
          {!!short.length&&<button className="filter" disabled={!!issues.length} onClick={async()=>{
            try{await navigator.clipboard.writeText(short.map(r=>r.product.sku+'\t'+String((r.amount-r.available)/1000).replace('.',',')).join('\n'));setCopyStatus('Дефицит скопирован')}
            catch{setCopyStatus('Нет доступа к буферу обмена. Используйте столбец «Не хватает».')}
          }}>Скопировать дефицит · {short.length}</button>}
          <span role="status">{copyStatus}</span>
        </div>
      </>}
    </section>}
    <p>Для возврата откройте проведённую приходную или расходную накладную.</p>
    {alert}
    <div className="panel">
      <div className="doc-actions">
        <input type="search" placeholder="Номер, товар, контрагент или автор" value={query} onChange={e=>search(e.target.value)}/>
        <select aria-label="Статус" value={status} onChange={e=>filter(e.target.value)}>
          <option value="">Все статусы</option><option value="draft">Черновики</option>
          <option value="posted">Проведённые</option><option value="corrected">Исправленные</option><option value="cancelled">Отменённые</option>
        </select>
        <button className="filter" disabled={busy} onClick={()=>run(load)}>Обновить</button>
      </div>
      <div className="table-wrap"><table><thead><tr><th>Документ</th><th>Дата</th><th>Контрагент</th><th>Статус</th><th>Позиций</th>{finance&&<th>Сумма</th>}</tr></thead>
        <tbody>{visible.map(d=><tr key={d.id} className="doc-row" onClick={()=>open(d.id)}>
          <td><button className="doc-number"><FileText size={14}/>{d.number}</button><small>{kinds[d.kind]}</small></td>
          <td>{d.date}</td><td>{d.party||'—'}</td><td><span className={'doc-state '+d.status}>{d.state}</span></td>
          <td>{d.lines.length}</td>{finance&&<td>{d.kind==='inventory'?'—':money(d.total)}</td>}
        </tr>)}
        {!visible.length&&<tr><td className="empty" colSpan={6}>{busy?'Загрузка…':'Нет документов для отображения'}</td></tr>}
        </tbody></table></div>
    </div>
  </section>
}
