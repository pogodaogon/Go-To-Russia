import { useState } from 'react'
import { Download, FileUp } from 'lucide-react'

const modes = {
  products: ['Товары', 'Нужны артикул и наименование. Можно добавить категорию, цены и остаток. Единицы — шт., кг, л, упак. Для учёта сроков и серий укажите «да» или «нет».'],
  locations: ['Адреса хранения', 'Укажите склад. Стеллаж, полка и ячейка дополнят код адреса через дефис.'],
  parties: ['Контрагенты', 'Нужны наименование и тип — поставщик, покупатель или оба.'],
  prices: ['Обновление цен', 'Укажите артикул и хотя бы одну цену. Пустая ячейка сохранит действующую цену.'],
  stock: ['Начальные остатки', 'Нужны артикул и количество. Для разных ячеек добавьте отдельные строки. Допускаются только товары без движений.'],
}
type Mode = keyof typeof modes
type Preview = {
  digest:string, errors:number, columns:Record<string,string>,
  rows:{number:number,values:Record<string,string>,action:string,error:string}[]
}
type Props = {token:string,device:string,refresh:()=>Promise<void>}
function download(blob:Blob,name:string){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(blob)
  a.download=name
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}

export function ImportPage({token,device,refresh}:Props){
  const [mode,setMode]=useState<Mode>('products')
  const [file,setFile]=useState<File>()
  const [preview,setPreview]=useState<Preview>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [done,setDone]=useState('')
  const [onlyErrors,filter]=useState(false)
  const [page,setPage]=useState(0)
  const [revision,reset]=useState(0)
  const fmt=file?.name.split('.').pop()?.toLowerCase()
  const rows=preview?.rows.filter(r=>!onlyErrors||r.error)||[]
  const keys=Object.keys(preview?.columns||{})
  function clear(){
    setError('');setDone('');setPage(0);setPreview(undefined);filter(false)
  }
  async function send(step:'template'|'preview'|'commit',format=fmt){
    setBusy(true);setError('');setDone('')
    try{
      if(!['csv','xlsx'].includes(format||''))throw Error('Выберите файл .xlsx или .csv')
      const headers=new Headers({Authorization:'Bearer '+token,'X-Device-ID':device})
      const params=new URLSearchParams({fmt:format!})
      if(step==='commit')params.set('digest',preview!.digest)
      if(step!=='template')headers.set('Content-Type','application/octet-stream')
      const r=await fetch('http://127.0.0.1:8000/api/import/'+mode+'/'+step+'?'+params,{
        method:step==='template'?'GET':'POST',headers,body:step==='template'?undefined:file,
      })
      if(!r.ok){
        const data=await r.json()
        if(step==='commit')setPreview(undefined)
        throw Error(typeof data.detail==='string'?data.detail:'Проверьте содержимое файла')
      }
      if(step==='template')download(await r.blob(),mode+'.'+format)
      if(step==='preview'){
        clear()
        setPreview(await r.json())
      }
      if(step==='commit'){
        const result=await r.json()
        clear();setFile(undefined);reset(revision+1)
        setDone('Импорт завершён. Обработано строк — '+result.count)
        await refresh()
      }
    }catch(e){setError(e instanceof Error?e.message:'Ошибка импорта')}
    finally{setBusy(false)}
  }
  function report(){
    const quote=(s:string)=>'"'+s.replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"'
    const lines=preview!.rows.filter(r=>r.error).map(r=>[String(r.number),r.error,...keys.map(k=>r.values[k]||'')])
    lines.unshift(['Строка','Ошибка',...keys.map(k=>preview!.columns[k])])
    download(new Blob(['\uFEFF'+lines.map(row=>row.map(quote).join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}),'errors.csv')
  }
  return <section className="security">
    <div className="welcome"><div><h1>Импорт данных</h1><p>Excel (.xlsx), первый лист или CSV · до 10 МБ и 10 000 строк</p></div></div>
    <fieldset disabled={busy}>
      <nav>{Object.entries(modes).map(([k,[title]])=><button key={k} aria-pressed={mode===k}
        onClick={()=>{clear();setMode(k as Mode);setFile(undefined);reset(revision+1)}}>{title}</button>)}</nav>
      <section className="panel">
        <div className="sec-actions"><h2>{modes[mode][0]}</h2><div className="sec-actions">
          {['xlsx','csv'].map(f=><button key={f} className="filter" onClick={()=>send('template',f)}><Download size={15}/>Шаблон {f.toUpperCase()}</button>)}
        </div></div>
        <p>{modes[mode][1]}</p>
        {(mode==='products'||mode==='stock')&&<p>Укажите существующий код адреса или оставьте поле пустым для MAIN-UNASSIGNED. Для серий и сроков внесите остатки через приёмку.</p>}
        <div className="sec-actions">
          <input style={{flex:1,minWidth:230}} key={revision} aria-label="Файл импорта" type="file" accept=".xlsx,.csv"
            onChange={e=>{clear();setFile(e.target.files?.[0])}}/>
          <button className="primary" disabled={!file} onClick={()=>send('preview')}><FileUp size={16}/>{busy?'Обработка…':'Проверить файл'}</button>
        </div>
        {error&&<div role="alert" className="sec-error">{error}</div>}
        {done&&<div role="status" className="sec-success">{done}</div>}
      </section>
      {preview&&<section className="panel" style={{marginTop:16}}>
        <div className="sec-actions"><h2>Предпросмотр · {preview.rows.length} строк</h2>
          {preview.errors>0?<button className="filter" onClick={report}><Download size={15}/>Отчёт об ошибках</button>:
            <button className="primary" onClick={()=>send('commit')}>Импортировать · {preview.rows.length}</button>}
        </div>
        {preview.errors>0?<p className="sec-error">Ошибок — {preview.errors}. Исправьте файл и выберите его заново. Данные не записаны.</p>:<p>Проверка пройдена. Просмотрите изменения перед импортом.</p>}
        {preview.errors>0&&<label><input type="checkbox" checked={onlyErrors} onChange={e=>{filter(e.target.checked);setPage(0)}}/> Только ошибки</label>}
        <div className="table-wrap"><table><thead><tr><th>Строка</th><th>Результат</th>{keys.map(k=><th key={k}>{preview.columns[k]}</th>)}</tr></thead>
          <tbody>{rows.slice(page*50,page*50+50).map(r=><tr key={r.number}>
            <td>{r.number}</td><td style={{minWidth:195,whiteSpace:'normal',color:r.error?'#ffac9e':'#80ddba'}}>{r.error||r.action}</td>
            {keys.map(k=><td key={k}>{r.values[k]||'—'}</td>)}
          </tr>)}</tbody></table></div>
        {rows.length>50&&<div className="sec-actions">
          <button className="filter" disabled={!page} onClick={()=>setPage(page-1)}>Назад</button>
          {page+1} / {Math.ceil(rows.length/50)}
          <button className="filter" disabled={(page+1)*50>=rows.length} onClick={()=>setPage(page+1)}>Далее</button>
        </div>}
      </section>}
    </fieldset>
  </section>
}
