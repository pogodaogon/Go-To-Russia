import {useEffect,useState} from 'react'

type Entry={type:'products'|'counterparties'|'locations';id:number;label:string}
const names={products:'Товар',counterparties:'Контрагент',locations:'Адрес хранения'}

export function Archive({token,device,refresh}:{token:string;device:string;refresh:()=>Promise<unknown>}) {
 const [items,setItems]=useState<Entry[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 async function load(){const r=await fetch('/api/archive',{headers:{Authorization:`Bearer ${token}`}});if(!r.ok)throw Error('Не удалось загрузить архив');setItems(await r.json())}
 useEffect(()=>{load().catch(e=>setError(e.message))},[token])
 async function restore(item:Entry){
  if(!window.confirm(`Восстановить «${item.label}» из архива?`))return
  setBusy(true);setError('')
  try{
   const r=await fetch(`/api/archive/${item.type}/${item.id}/restore`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'X-Device-ID':device}})
   if(!r.ok){const d=await r.json().catch(()=>({}));throw Error(typeof d.detail==='string'?d.detail:'Не удалось восстановить запись')}
   await Promise.all([load(),refresh()])
  }catch(e){setError(e instanceof Error?e.message:'Ошибка соединения')}finally{setBusy(false)}
 }
 return <section><div className="welcome"><div><h1>Архив</h1><p>Архивные товары, контрагенты и адреса можно восстановить.</p></div></div>
 {error&&<div className="form-message" role="alert">{error}</div>}
 <section className="panel stock-panel"><div className="table-wrap"><table><thead><tr><th>ТИП</th><th>ЗАПИСЬ</th><th></th></tr></thead><tbody>
 {items.map(item=><tr key={`${item.type}-${item.id}`}><td>{names[item.type]}</td><td>{item.label}</td><td><button className="filter" disabled={busy} onClick={()=>restore(item)}>Восстановить</button></td></tr>)}
 {!items.length&&<tr><td colSpan={3} className="empty">Архив пуст</td></tr>}</tbody></table></div></section></section>
}
