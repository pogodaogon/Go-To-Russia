import {useEffect,useState} from 'react'

type Item={id:number;request_id:number;request_name:string;name:string;product_id:number|null;unit:string;quantity:string;received:string;remaining:string;status:string}
type Product={id:number;name:string;track_serial?:boolean;track_expiry?:boolean}
type Location={id:number;code:string}
type Form={quantity:string;location:string;batch:string;expires:string;serials:string}
const empty=(remaining:string):Form=>({quantity:String(remaining),location:'',batch:'',expires:'',serials:''})

export function ExpectedReceipts({token,device,products,locations,onReceived,revision}:{token:string;device:string;products:Product[];locations:Location[];onReceived:()=>Promise<void>;revision:number}){
 const [items,setItems]=useState<Item[]>([]),[forms,setForms]=useState<Record<number,Form>>({})
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 async function load(){const r=await fetch('/api/production/expected-receipts',{headers:{Authorization:`Bearer ${token}`}});if(!r.ok)throw Error('Не удалось загрузить ожидаемые приёмки');setItems(await r.json())}
 useEffect(()=>{load().catch(e=>setError(e.message))},[token,revision])
 function change(item:Item,updates:Partial<Form>){setForms({...forms,[item.id]:{...(forms[item.id]||empty(item.remaining)),...updates}})}
 async function receive(item:Item){
  const f=forms[item.id]||empty(item.remaining);setError('');setNotice('')
  if(!f.location){setError('Выберите ячейку для приёмки');return}
  if(!f.quantity){setError('Укажите количество');return}
  setBusy(true)
  try{
   const r=await fetch(`/api/production/expected-receipts/${item.id}/receive`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'X-Device-ID':device,'Content-Type':'application/json'},body:JSON.stringify({quantity:f.quantity,destination_location_id:Number(f.location),batch_number:f.batch,expires_at:f.expires||null,serial_numbers:f.serials.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean)})})
   const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'Не удалось провести приёмку')
   setForms(prev=>{const next={...prev};delete next[item.id];return next});setNotice(`Принято. Документ ${data.document}; осталось ${data.remaining} ${item.unit}.`)
   await Promise.all([load(),onReceived()])
  }catch(e){setError(e instanceof Error?e.message:'Ошибка соединения')}finally{setBusy(false)}
 }
 const pending=items.filter(x=>x.status==='open')
 return <section className="panel" style={{padding:18,margin:'12px 0'}}><h2>Ожидаемые приёмки</h2><p>Создаются при отметке «Материалы заказаны». Проверьте количество и ячейку перед приёмкой.</p>
 {error&&<div role="alert" className="form-message">{error}</div>}{notice&&<div role="status" className="form-message">{notice}</div>}
 {!pending.length&&<p>Ожидаемых приёмок нет.</p>}{pending.map(item=>{const f=forms[item.id]||empty(item.remaining);const product=products.find(p=>p.id===item.product_id);return <div key={item.id} className="panel" style={{padding:12,margin:'10px 0'}}>
 <h3>{item.name} · заявка №{item.request_id} ({item.request_name})</h3><p>Заказано: {item.quantity} {item.unit} · принято: {item.received} · осталось: {item.remaining}</p>
 {!item.product_id&&<p>Сначала привяжите материал к карточке товара в заявке ниже.</p>}
 <label>Принять количество<input type="number" min="0.001" max={item.remaining} step="0.001" value={f.quantity} onChange={e=>change(item,{quantity:e.target.value})}/></label>
 <label>Целевая ячейка<select value={f.location} onChange={e=>change(item,{location:e.target.value})}><option value="">Выберите ячейку</option>{locations.map(l=><option key={l.id} value={l.id}>{l.code}</option>)}</select></label>
 <label>Номер партии<input placeholder="Например: ПАРТИЯ-001" value={f.batch} onChange={e=>change(item,{batch:e.target.value})}/></label>
 {product?.track_expiry&&<label>Срок годности<input type="date" value={f.expires} onChange={e=>change(item,{expires:e.target.value})}/></label>}
 {product?.track_serial&&<label>Серийные номера<textarea placeholder="По одному номеру на строку" value={f.serials} onChange={e=>change(item,{serials:e.target.value})}/></label>}
 <button className="primary" disabled={busy||!item.product_id} onClick={()=>receive(item)}>Принять</button></div>})}
 </section>
}
