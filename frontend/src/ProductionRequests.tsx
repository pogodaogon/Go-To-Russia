import {useEffect,useState} from 'react'
import {ExpectedReceipts} from './ExpectedReceipts'

type Product={id:number;name:string;sku:string;unit:string;track_serial?:boolean;track_expiry?:boolean}
type Location={id:number;code:string}
type Batch={id:number;product_id:number;batch_number:string;quantity:string}
type Line={id:number;name:string;product_id:number|null;quantity:string;unit:string;available:string;shortage:string}
type Request={id:number;output_name:string;output_product_id:number|null;output_quantity:string;output_unit:string;status:string;comment:string;created_by:string;production_order_id:number|null;production_status:string|null;has_expected_receipts:boolean;has_shortage:boolean;materials:Line[]}
type Entry={text:string;quantity:string;unit:string}
const units=['шт.','кг','л','упак.']
const blank=():Entry=>({text:'',quantity:'',unit:'шт.'})
const statuses:Record<string,string>={pending:'Ожидает согласования',approved:'Согласована',ordered:'Материалы заказаны',rejected:'Отклонена',cancelled:'Отменена',converted:'Передано в производство'}

export function ProductionRequests({mode,token,device,products,locations,canManage,refresh}:{mode:'create'|'list';token:string;device:string;products:Product[];locations:Location[];canManage:boolean;refresh:()=>Promise<unknown>}){
 const [items,setItems]=useState<Request[]>([]),[batches,setBatches]=useState<Batch[]>([])
 const [output,setOutput]=useState(''),[outUnit,setOutUnit]=useState('шт.'),[outQty,setOutQty]=useState('1'),[lines,setLines]=useState<Entry[]>([blank()])
 const [bindings,setBindings]=useState<Record<string,string>>({}),[alloc,setAlloc]=useState<Record<string,string>>({}),[comments,setComments]=useState<Record<number,string>>({})
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
 const [showHistory,setShowHistory]=useState(false)
 const [receiptRevision,setReceiptRevision]=useState(0)
 const label=(p:Product)=>`${p.name} · ${p.sku}`
 const find=(text:string)=>products.find(p=>label(p)===text)
 async function api(url:string,method='GET',body?:unknown){
  const res=await fetch(url,{method,headers:{Authorization:`Bearer ${token}`,'X-Device-ID':device,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
  if(!res.ok){const d=await res.json().catch(()=>({}));throw Error(typeof d.detail==='string'?d.detail:'Не удалось выполнить операцию')}
  return res.json()
 }
 async function load(){const [a,b]=await Promise.all([api('/api/production/requests'),api('/api/batches?include_empty=true')]);setItems(a);setBatches(b)}
 useEffect(()=>{if(mode==='list')load().catch(e=>setError(e.message))},[token,mode])
 async function run(task:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await task();if(mode==='list'){await load();setReceiptRevision(v=>v+1)}await refresh()}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}}
 async function submit(e:React.FormEvent){e.preventDefault();await run(async()=>{
  const p=find(output)
  await api('/api/production/requests','POST',{output_name:p?.name||output,output_product_id:p?.id||null,output_unit:outUnit,output_quantity:outQty,materials:lines.map(l=>{const x=find(l.text);return {name:x?.name||l.text,product_id:x?.id||null,unit:l.unit,quantity:l.quantity}})})
  setOutput('');setOutQty('1');setOutUnit('шт.');setLines([blank()]);setNotice('Заявка создана и ожидает согласования руководителем. Она доступна в разделе «Заявки на материалы».')
 })}
 function changeLine(i:number,update:Partial<Entry>){setLines(lines.map((l,j)=>j===i?{...l,...update}:l))}
 function selectText(value:string,change:(unit:string)=>void){const p=find(value);if(p)change(p.unit)}
 function bindValue(key:string,fallback:number|null){return bindings[key]??(fallback?String(fallback):'')}
 return <section className="security">
 {mode==='list'&&<div className="welcome"><div><h1>Заявки на материалы</h1><p>Согласование, резерв и подготовка материалов к производству</p></div></div>}
 {error&&<div role="alert" className="form-message">{error}</div>}{notice&&<div role="status" className="form-message">{notice}</div>}
 {mode==='create'&&<section className="panel" style={{padding:18,marginBottom:18}}><h2>Новое производственное задание</h2><p>Введите новое название или выберите существующий товар. Заявка поступит руководителю на согласование.</p>
 <datalist id="production-catalog">{products.map(p=><option key={p.id} value={label(p)}/>)}</datalist><form className="count-form" onSubmit={submit}>
 <label>Что нужно изготовить<input required list="production-catalog" placeholder="Например: Стеллаж металлический" value={output} onChange={e=>{setOutput(e.target.value);selectText(e.target.value,setOutUnit)}}/></label>
 <label>Количество<input required type="number" min="0.001" step="0.001" placeholder="Например: 1" value={outQty} onChange={e=>setOutQty(e.target.value)}/></label>
 <label>Единица<select value={outUnit} onChange={e=>setOutUnit(e.target.value)}>{units.map(x=><option key={x}>{x}</option>)}</select></label>
 <h3>Необходимые материалы</h3>{lines.map((l,i)=><div className="panel" style={{padding:12,marginBottom:8}} key={i}>
 <label>Материал<input required list="production-catalog" placeholder="Например: Доска 2 м" value={l.text} onChange={e=>{const value=e.target.value;const p=find(value);changeLine(i,{text:value,...(p?{unit:p.unit}:{})})}}/></label>
 <label>Количество<input required type="number" min="0.001" step="0.001" placeholder="Например: 8" value={l.quantity} onChange={e=>changeLine(i,{quantity:e.target.value})}/></label>
 <label>Единица<select value={l.unit} onChange={e=>changeLine(i,{unit:e.target.value})}>{units.map(x=><option key={x}>{x}</option>)}</select></label>
 {lines.length>1&&<button type="button" className="filter" onClick={()=>setLines(lines.filter((_,j)=>i!==j))}>Удалить</button>}</div>)}
 <button className="filter" type="button" onClick={()=>setLines([...lines,blank()])}>Добавить материал</button><button className="primary" disabled={busy}>Отправить на согласование</button></form></section>}
 {mode==='list'&&<><ExpectedReceipts token={token} device={device} products={products} locations={locations} revision={receiptRevision} onReceived={async()=>{await Promise.all([load(),refresh()])}}/><h2>{showHistory?'История заявок':'Активные заявки'}</h2><button type="button" className="filter" onClick={()=>setShowHistory(!showHistory)}>{showHistory?'Показать активные':'Показать историю'}</button>{items.filter(req=>showHistory?(['rejected','cancelled'].includes(req.status)||['completed','cancelled'].includes(req.production_status||'')):(!['rejected','cancelled'].includes(req.status)&&!['completed','cancelled'].includes(req.production_status||''))).length===0&&<p>{showHistory?'История пуста':'Активных заявок нет'}</p>}{items.filter(req=>showHistory?(['rejected','cancelled'].includes(req.status)||['completed','cancelled'].includes(req.production_status||'')):(!['rejected','cancelled'].includes(req.status)&&!['completed','cancelled'].includes(req.production_status||''))).map(req=><section className="panel" key={req.id} style={{padding:18,margin:'12px 0'}}>
 <h2>Заявка №{req.id}: {req.output_name} — {req.output_quantity} {req.output_unit}</h2><p>{req.production_status==='completed'?'Завершено':statuses[req.status]||req.status} · автор: {req.created_by}{req.production_order_id?' · задание №'+req.production_order_id:''}</p>
 {req.comment&&<p>Комментарий: {req.comment}</p>}
 {!req.production_order_id?<table><thead><tr><th>Материал</th><th>Нужно</th><th>Доступно</th><th>Не хватает</th></tr></thead><tbody>{req.materials.map(l=><tr key={l.id}><td>{l.name}{!l.product_id?' · новая позиция':''}</td><td>{l.quantity} {l.unit}</td><td>{l.available}</td><td>{l.shortage}</td></tr>)}</tbody></table>:<p>{req.production_status==='cancelled'?'Задание отменено; переданные материалы возвращены.':'Материалы переданы в производство.'} Подробности — в задании №{req.production_order_id} в разделе «Производство».</p>}
 {req.has_shortage&&['pending','approved','ordered'].includes(req.status)&&<p>Ожидает материалы или привязку новых позиций к каталогу.</p>}
 {!req.has_shortage&&['approved','ordered'].includes(req.status)&&<p>Материалы доступны; выберите адреса для передачи в производство. Количество указано без проверки конкретной партии и ячейки.</p>}
 {canManage&&['pending','approved','ordered'].includes(req.status)&&<div style={{marginTop:16}}><h3>Привязка к каталогу</h3><p>Если позиции ещё нет, сначала создайте её в разделе «Товары».</p>
 <label>Готовое изделие<select value={bindValue(`out-${req.id}`,req.output_product_id)} onChange={e=>setBindings({...bindings,[`out-${req.id}`]:e.target.value})}><option value="">Выберите карточку</option>{products.filter(p=>p.unit===req.output_unit).map(p=><option key={p.id} value={p.id}>{label(p)}</option>)}</select></label>
 {req.materials.map(l=><label key={l.id}>{l.name}<select value={bindValue(`line-${l.id}`,l.product_id)} disabled={req.status!=='pending'&&Boolean(l.product_id)} onChange={e=>setBindings({...bindings,[`line-${l.id}`]:e.target.value})}><option value="">Выберите карточку</option>{products.filter(p=>p.unit===l.unit).map(p=><option key={p.id} value={p.id}>{label(p)}</option>)}</select></label>)}
 <button className="filter" disabled={busy} onClick={()=>run(async()=>{const mapped:Record<number,number>={};for(const l of req.materials){const v=bindValue(`line-${l.id}`,l.product_id);if(v)mapped[l.id]=Number(v)}const out=bindValue(`out-${req.id}`,req.output_product_id);await api(`/api/production/requests/${req.id}/bind`,'POST',{output_product_id:out?Number(out):null,materials:mapped});setNotice('Привязка сохранена')})}>Сохранить привязку</button>
 <label>Комментарий<input placeholder="Например: согласовать закупку" value={comments[req.id]||''} onChange={e=>setComments({...comments,[req.id]:e.target.value})}/></label>
 {req.status==='pending'&&<button className="primary" disabled={busy} onClick={()=>run(async()=>{await api(`/api/production/requests/${req.id}/decision`,'POST',{action:'approve',comment:comments[req.id]||''});setNotice('Заявка согласована, доступные материалы зарезервированы')})}>Согласовать</button>}
 {req.status==='approved'&&req.has_shortage&&<><p>Заказ поставщику оформляется отдельно. После отметки появится ожидаемая приёмка.</p><button className="filter" disabled={busy} onClick={()=>run(async()=>{await api(`/api/production/requests/${req.id}/decision`,'POST',{action:'order',comment:comments[req.id]||''});setNotice('Ожидаемые приёмки созданы.')})}>Материалы заказаны</button></>}
 {req.status==='ordered'&&req.has_shortage&&!req.has_expected_receipts&&<button className="filter" disabled={busy} onClick={()=>run(async()=>{await api(`/api/production/requests/${req.id}/decision`,'POST',{action:'prepare'});setNotice('Ожидаемые приёмки созданы.')})}>Создать ожидаемую приёмку для старой заявки</button>}
 {['approved','ordered'].includes(req.status)&&<button className="filter" disabled={busy} onClick={()=>run(async()=>{await api(`/api/production/requests/${req.id}/decision`,'POST',{action:'refresh',comment:comments[req.id]||''});setNotice('Наличие и резерв обновлены')})}>Обновить резерв</button>}
 <button className="filter" disabled={busy} onClick={()=>run(async()=>{await api(`/api/production/requests/${req.id}/decision`,'POST',{action:'reject',comment:comments[req.id]||''});setNotice('Заявка отклонена, резерв освобождён')})}>Отклонить</button></div>}
 {['approved','ordered'].includes(req.status)&&!req.has_shortage&&req.output_product_id&&req.materials.every(l=>l.product_id)&&<div style={{marginTop:16}}><h3>Передать материалы в производство</h3>
 <label>Ячейка готовой продукции<select value={alloc[`out-${req.id}`]||''} onChange={e=>setAlloc({...alloc,[`out-${req.id}`]:e.target.value})}><option value="">Выберите ячейку</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>
 {req.materials.map(l=><div key={l.id}><label>{l.name}: исходная ячейка<select value={alloc[`loc-${l.id}`]||''} onChange={e=>setAlloc({...alloc,[`loc-${l.id}`]:e.target.value})}><option value="">Выберите ячейку</option>{locations.map(x=><option key={x.id} value={x.id}>{x.code}</option>)}</select></label>
 <label>Партия<select value={alloc[`batch-${l.id}`]||''} onChange={e=>setAlloc({...alloc,[`batch-${l.id}`]:e.target.value})}><option value="">Без партии</option>{batches.filter(b=>b.product_id===l.product_id&&Number(b.quantity)>0).map(b=><option key={b.id} value={b.id}>{b.batch_number} · {b.quantity}</option>)}</select></label></div>)}
 <button className="primary" disabled={busy} onClick={()=>run(async()=>{const dest=alloc[`out-${req.id}`];if(!dest||req.materials.some(l=>!alloc[`loc-${l.id}`]))throw Error('Выберите все ячейки');await api(`/api/production/requests/${req.id}/start`,'POST',{output_location_id:Number(dest),materials:req.materials.map(l=>({line_id:l.id,source_location_id:Number(alloc[`loc-${l.id}`]),batch_id:alloc[`batch-${l.id}`]?Number(alloc[`batch-${l.id}`]):null}))});setNotice('Материалы переданы. Откройте раздел «Производство» для завершения задания')})}>Передать материалы</button></div>}
 </section>)}</>}
 </section>
}
