import { useState } from 'react'
import { Barcode, Printer } from 'lucide-react'

type Item={id:number,name:string,sku:string,unit:string,barcode?:string|null,quantity:number,sale_price?:string,purchase_price?:string}
type Place={id:number,code:string}
type ScanProps={
  products:Item[], locations:Place[], onProduct:(item:Item)=>void,
  onLocation?:(place:Place)=>void, focus?:boolean
}

export function increment(value:string){
  return String((Math.round(Number(value||0)*1000)+1000)/1000)
}

export function Scanner({products,locations,onProduct,onLocation,focus}:ScanProps){
  const [feedback,show]=useState('')
  const [failed,setFailed]=useState(false)
  function read(value:string){
    const code=value.trim()
    if(!code)return
    try{
      const matches=products.filter(p=>p.barcode?.trim()===code)
      const location=locations.find(l=>'NXLOC'+l.id===code.toUpperCase().replace(/^ТЧДЩС/,'NXLOC'))
      if(matches.length>1||(matches.length&&location))throw Error('Код неоднозначен. Проверьте карточки товаров.')
      if(location){
        if(!onLocation)throw Error('Сейчас ожидается штрихкод товара')
        onLocation(location)
        show('Ячейка · '+location.code)
      }else{
        const product=matches[0]
        if(!product)throw Error('Код не найден · '+code)
        onProduct(product)
        show(product.name+' · '+product.sku)
      }
      setFailed(false)
    }catch(e){setFailed(true);show(e instanceof Error?e.message:'Ошибка чтения')}
  }
  return <div style={{margin:'12px 0'}}>
    <label style={{display:'flex',alignItems:'center',gap:9,background:'#101116',border:'1px solid #625bb0',borderRadius:7,padding:'4px 10px'}}>
      <Barcode size={19} color="#b4aaff"/>
      <input autoFocus={focus} autoComplete="off" aria-label="Сканер" placeholder={onLocation&&!products.length?'QR ячейки · Enter':onLocation?'Штрихкод товара или QR ячейки · Enter':'Штрихкод товара · Enter'}
        style={{flex:1,minWidth:0,height:32,border:0,background:'transparent',color:'#eee',fontSize:12}}
        onKeyDown={e=>{
          if(e.key!=='Enter'&&e.key!=='Tab')return
          if(e.key==='Tab'&&!e.currentTarget.value)return
          e.preventDefault()
          e.stopPropagation()
          read(e.currentTarget.value)
          e.currentTarget.value=''
        }}/>
    </label>
    {feedback&&<div role="status" style={{fontSize:12,marginTop:6,color:failed?'#ffad96':'#7cdeb7'}}>{feedback}</div>}
  </div>
}

type Props={token:string,device:string,products:Item[],locations:Place[],refresh:()=>Promise<void>,canPrint:boolean}
export function Labels({token,device,products,locations,refresh,canPrint}:Props){
  const [kind,setKind]=useState('product')
  const [selection,setSelection]=useState<number[]>([])
  const [query,search]=useState('')
  const [copies,setCopies]=useState('1')
  const [paper,setPaper]=useState('A4')
  const [message,setMessage]=useState('')
  const [busy,setBusy]=useState(false)
  const [hit,setHit]=useState<number>()
  const rows=kind==='product'?products.map(p=>({id:p.id,title:p.name,subtitle:p.sku,code:p.barcode||'',stock:p.quantity+' '+p.unit})):
    locations.map(l=>({id:l.id,title:l.code,subtitle:'Ячейка',code:'NXLOC'+l.id,stock:''}))
  const visible=rows.filter(r=>hit?r.id===hit:[r.title,r.subtitle,r.code].join(' ').toLowerCase().includes(query.toLowerCase()))
  function switchTo(type:string,id?:number){
    if(type!==kind)setSelection([])
    setKind(type);search('');setMessage('');setHit(id)
  }
  async function act(generate:boolean){
    setBusy(true);setMessage('')
    try{
      const r=await fetch('http://127.0.0.1:8000/api/'+(generate?'barcodes/generate':'labels/pdf'),{
        method:'POST',headers:{Authorization:'Bearer '+token,'X-Device-ID':device,'Content-Type':'application/json'},
        body:JSON.stringify({ids:selection,kind,paper,copies:Number(copies)})
      })
      if(!r.ok){
        const d=await r.json()
        throw Error(typeof d.detail==='string'?d.detail:'Проверьте количество этикеток')
      }
      if(generate){
        const d=await r.json()
        await refresh()
        setMessage('Присвоено кодов · '+d.created)
      }else{
        const url=URL.createObjectURL(await r.blob())
        const a=document.createElement('a')
        a.href=url;a.download='NEXORA-'+kind+'-'+paper+'.pdf';a.click()
        setTimeout(()=>URL.revokeObjectURL(url),60000)
        setMessage('Откройте скачанный PDF и печатайте в масштабе 100%.')
      }
    }catch(e){setMessage(e instanceof Error?e.message:'Ошибка соединения')}
    finally{setBusy(false)}
  }
  const count=selection.length*Number(copies)
  return <section className="security">
    <div className="welcome"><div><h1>Штрихкоды и этикетки</h1><p>USB-сканер в режиме клавиатуры · завершение ввода Enter или Tab</p></div></div>
    <fieldset disabled={busy}>
      <nav><button aria-pressed={kind==='product'} onClick={()=>switchTo('product')}>Товары</button>
        <button aria-pressed={kind==='location'} onClick={()=>switchTo('location')}>QR ячеек</button></nav>
      <section className="panel">
        <Scanner focus products={products} locations={locations} onProduct={p=>switchTo('product',p.id)} onLocation={l=>switchTo('location',l.id)}/>
        <div className="sec-actions">
          <input type="search" value={query} placeholder="Поиск по названию или коду" onChange={e=>{search(e.target.value);setHit(undefined)}}/>
          {hit&&<button className="filter" onClick={()=>setHit(undefined)}>Показать все</button>}
          {canPrint&&<>
            <button className="filter" onClick={()=>setSelection(visible.map(r=>r.id))}>Выбрать найденные</button>
            <button className="filter" onClick={()=>setSelection([])}>Снять выбор</button>
          </>}
        </div>
        {canPrint&&<div className="sec-actions">
          <b>Выбрано · {selection.length}</b>
          {kind==='product'&&<button className="filter" disabled={!selection.length||selection.length>500}
            onClick={()=>act(true)}>Присвоить недостающие коды</button>}
          <select aria-label="Бумага" style={{width:175,flex:'none'}} value={paper} onChange={e=>setPaper(e.target.value)}>
            <option value="A4">А4 · 21 этикетка</option><option value="58x40">Лента · 58 × 40 мм</option>
          </select>
          <label>Копий каждой <input style={{width:70}} type="number" min={1} max={500} value={copies} onChange={e=>setCopies(e.target.value)}/></label>
          <button className="primary" disabled={!Number.isInteger(Number(copies))||count<1||count>500} onClick={()=>act(false)}><Printer size={15}/>PDF для печати · {count}</button>
        </div>}
        {count>500&&<p>Выберите до 500 этикеток за раз.</p>}
        {message&&<p role="status">{message}</p>}
        <div className="table-wrap"><table><thead><tr>{canPrint&&<th>Выбор</th>}<th>{kind==='product'?'Товар':'Адрес'}</th><th>Код</th><th>Остаток</th></tr></thead>
          <tbody>{visible.map(row=><tr key={row.id}>
            {canPrint&&<td><input type="checkbox" aria-label={row.title} checked={selection.includes(row.id)}
              onChange={e=>setSelection(e.target.checked?[...selection,row.id]:selection.filter(i=>i!==row.id))}/></td>}
            <td>{row.title} · {row.subtitle}</td><td className="mono">{row.code||'Без кода'}</td><td>{row.stock}</td>
          </tr>)}</tbody></table></div>
        {!visible.length&&<p>Нет подходящих записей</p>}
      </section>
    </fieldset>
  </section>
}
