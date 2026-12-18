import {useEffect, useState} from 'react'
import {ProductionRequests} from './ProductionRequests'

type Product={id:number; name:string; sku:string; unit:string; track_expiry?:boolean}
type Location={id:number;code:string}
type Batch={id:number;product_id:number;batch_number:string;quantity:number;expires_at:string|null}
type Material={id:number;product_id:number;source_location_id:number;product_name?:string;source_code?:string;batch_id:number|null;planned_quantity:string;transferred_quantity:string;consumed_quantity:string}
type Order={id:number;status:string;output_product_id:number;output_location_id:number;output_name?:string;output_location_code?:string;output_quantity:string;output_batch_number:string;created_by:string;materials:Material[]}
type Line={product_id:string;source_location_id:string;batch_id:string;quantity:string}
const empty=():Line=>({product_id:'',source_location_id:'',batch_id:'',quantity:''})

export function Production({token,device,products,locations,refresh,canManage}:{token:string;device:string;products:Product[];locations:Location[];refresh:()=>Promise<unknown>;canManage:boolean}) {
 const [orders,setOrders]=useState<Order[]>([]),[batches,setBatches]=useState<Batch[]>([])
 const [output,setOutput]=useState(''),[destination,setDestination]=useState(''),[quantity,setQuantity]=useState('1')
 const [lines,setLines]=useState<Line[]>([empty()]),[used,setUsed]=useState<Record<number,string>>({})
 const [outputBatch,setOutputBatch]=useState<Record<number,string>>({}),[expiry,setExpiry]=useState<Record<number,string>>({})
 const [showHistory,setShowHistory]=useState(false)
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
 async function request(url:string,method='GET',body?:unknown){
  const r=await fetch(url,{method,headers:{Authorization:`Bearer ${token}`,'X-Device-ID':device,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
  if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(typeof d.detail==='string'?d.detail:'Не удалось выполнить операцию')}
  return r.json()
 }
 async function load(){const [a,b]=await Promise.all([request('/api/production/orders'),request('/api/batches?include_empty=true')]);setOrders(a);setBatches(b)}
 useEffect(()=>{load().catch(e=>setError(e.message))},[token])
 async function run(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();await Promise.all([load(),refresh()])}catch(e){setError(e instanceof Error?e.message:'Ошибка')}finally{setBusy(false)}}
 function change(i:number,value:Partial<Line>){setLines(lines.map((x,j)=>j===i?{...x,...value}:x))}
 function name(id:number){return products.find(p=>p.id===id)?.name||`Товар ${id}`}
 function address(id:number){return locations.find(l=>l.id===id)?.code||`Адрес ${id}`}
 async function create(e:React.FormEvent){e.preventDefault();await run(async()=>{
  await request('/api/production/orders','POST',{output_product_id:Number(output),output_location_id:Number(destination),output_quantity:quantity,materials:lines.map(l=>({product_id:Number(l.product_id),source_location_id:Number(l.source_location_id),batch_id:l.batch_id?Number(l.batch_id):null,quantity:l.quantity}))})
  setOutput('');setDestination('');setQuantity('1');setLines([empty()]);setNotice('Задание создано. Проверьте его и передайте материалы.')
 })}
 return <section className="security"><div className="welcome"><div><h1>Производство</h1><p>Задания, материалы и выпуск готовой продукции</p></div></div>
 {error&&<div className="form-message" role="alert">{error}</div>}{notice&&<div className="form-message" role="status">{notice}</div>}
 <ProductionRequests mode="create" token={token} device={device} products={products} locations={locations} canManage={canManage} refresh={refresh}/>
 <details><summary>Быстрое задание для товаров из каталога</summary><section className="panel" style={{padding:18}}><h2>Быстрое задание</h2><form className="count-form" onSubmit={create}>
 <label>Готовое изделие<select required value={output} onChange={e=>setOutput(e.target.value)}><option value="">Выберите товар</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
 <label>Количество изделий<input required type="number" min="0.001" step="0.001" placeholder="Например: 1" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
 <label>Куда поместить готовый товар<select required value={destination} onChange={e=>setDestination(e.target.value)}><option value="">Выберите ячейку</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>
 <h3>Материалы</h3>{lines.map((l,i)=><div key={i} className="panel" style={{padding:12,marginBottom:8}}>
 <label>Материал<select required value={l.product_id} onChange={e=>change(i,{product_id:e.target.value,batch_id:''})}><option value="">Выберите материал</option>{products.map(p=><option key={p.id} value={p.id}>{p.name} · {p.sku}</option>)}</select></label>
 <label>Исходная ячейка<select required value={l.source_location_id} onChange={e=>change(i,{source_location_id:e.target.value})}><option value="">Выберите ячейку</option>{locations.map(x=><option key={x.id} value={x.id}>{x.code}</option>)}</select></label>
 <label>Партия<select value={l.batch_id} onChange={e=>change(i,{batch_id:e.target.value})}><option value="">Без партии</option>{batches.filter(b=>b.product_id===Number(l.product_id)&&Number(b.quantity)>0).map(b=><option key={b.id} value={b.id}>{b.batch_number} · доступно {b.quantity}{b.expires_at?' · до '+b.expires_at:''}</option>)}</select></label>
 <label>Количество<input required type="number" min="0.001" step="0.001" placeholder="Например: 20" value={l.quantity} onChange={e=>change(i,{quantity:e.target.value})}/></label>
 {lines.length>1&&<button type="button" className="filter" onClick={()=>setLines(lines.filter((_,j)=>i!==j))}>Удалить материал</button>}</div>)}
 <button type="button" className="filter" onClick={()=>setLines([...lines,empty()])}>Добавить материал</button><button className="primary" disabled={busy}>Создать задание</button></form></section></details>
 <h2>{showHistory?'История заданий':'Активные задания'}</h2><button type="button" className="filter" onClick={()=>setShowHistory(!showHistory)}>{showHistory?'Показать активные':'Показать историю'}</button>{orders.filter(o=>showHistory?['completed','cancelled'].includes(o.status):!['completed','cancelled'].includes(o.status)).length===0&&<p>{showHistory?'В истории пока нет заданий':'Активных заданий нет'}</p>}{orders.filter(o=>showHistory?['completed','cancelled'].includes(o.status):!['completed','cancelled'].includes(o.status)).map(o=><section className="panel" key={o.id} style={{padding:18,margin:'12px 0'}}>
 <h3>Задание №{o.id} · {o.output_name||name(o.output_product_id)} — {o.output_quantity}</h3><p>Статус: {o.status==='draft'?'Черновик':o.status==='in_progress'?'В работе':o.status==='cancelled'?'Отменено':'Завершено'} · готовая продукция: {o.output_location_code||address(o.output_location_id)}{o.output_batch_number?' · партия выпуска: '+o.output_batch_number:''}</p>
 {o.materials.map(m=><div key={m.id} style={{margin:'10px 0'}}><b>{m.product_name||name(m.product_id)}</b> · {m.source_code||address(m.source_location_id)} · партия: {batches.find(b=>b.id===m.batch_id)?.batch_number||'без партии'} · передано: {m.transferred_quantity} · по плану: {m.planned_quantity}
 {o.status==='completed'&&<span> · использовано: {m.consumed_quantity}</span>}
 {o.status==='in_progress'&&<label>Фактический расход<input type="number" min="0" max={m.transferred_quantity} step="0.001" placeholder="Например: 18" value={used[m.id]??''} onChange={e=>setUsed({...used,[m.id]:e.target.value})}/></label>}</div>)}
 {o.status==='draft'&&<button disabled={busy} className="primary" onClick={()=>run(async()=>{await request(`/api/production/orders/${o.id}/start`,'POST');setNotice('Материалы переданы в производство')})}>Передать материалы</button>}
 {['draft','in_progress'].includes(o.status)&&<button disabled={busy} className="filter" onClick={()=>{if(window.confirm(o.status==='in_progress'?'Отменить задание и вернуть все переданные материалы в исходные ячейки?':'Отменить черновик задания?'))void run(async()=>{await request(`/api/production/orders/${o.id}/cancel`,'POST');setNotice('Задание отменено')})}}>Отменить задание</button>}
 {o.status==='in_progress'&&<><label>Партия готовой продукции<input placeholder="Например: ШКАФ-001" value={outputBatch[o.id]||''} onChange={e=>setOutputBatch({...outputBatch,[o.id]:e.target.value})}/></label>
 {products.find(p=>p.id===o.output_product_id)?.track_expiry&&<label>Срок годности<input type="date" value={expiry[o.id]||''} onChange={e=>setExpiry({...expiry,[o.id]:e.target.value})}/></label>}
 <button disabled={busy} className="primary" onClick={()=>run(async()=>{if(o.materials.some(m=>used[m.id]===undefined||used[m.id]===''))throw Error('Укажите расход для каждого материала');await request(`/api/production/orders/${o.id}/complete`,'POST',{materials:o.materials.map(m=>({material_id:m.id,quantity:used[m.id]})),output_batch_number:outputBatch[o.id]||'',output_expires_at:expiry[o.id]||null});setNotice('Задание завершено, излишки возвращены')})}>Завершить задание</button></>}
 </section>)}
 </section>
}
