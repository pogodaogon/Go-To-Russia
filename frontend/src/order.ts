type Item = {id:number, name:string, sku:string, barcode?:string|null, unit:string, quantity:number}
type Hold = {product_id:number, status:string, quantity:number}
const key=(s:string)=>s.trim().replace(/\s+/g,' ').toLowerCase()
export function parseOrder<T extends Item>(text:string,products:T[],holds:Hold[]){
  const index=new Map<string,Set<T>>()
  for(const p of products) for(const value of [p.sku,p.barcode,p.name]){
    if(!value)continue
    const k=key(value)
    if(!index.has(k))index.set(k,new Set())
    index.get(k)!.add(p)
  }
  const free=new Map(products.map(p=>[p.id,Math.round(Number(p.quantity)*1000)]))
  for(const r of holds)if(r.status==='active')
    free.set(r.product_id,(free.get(r.product_id)??0)-Math.round(Number(r.quantity)*1000))
  const issues:string[]=[]
  const grouped=new Map<number,{product:T,amount:number,available:number,count:number}>()
  const lines=text.split(/\r?\n/)
  if(lines.filter(line=>line.trim()).length>1000)return {issues:['Вставьте до 1 000 строк'],rows:[]}
  lines.forEach((raw,i)=>{
    const line=raw.trim()
    if(!line)return
    const error=(message:string)=>issues.push('Строка '+(i+1)+' · '+message)
    const match=line.match(/^(.+?)(?:\s*[;*×]\s*|\s+[xх]\s*|\s+)(\d+(?:[.,]\d{1,3})?)\s*(шт\.?|кг|л|упак\.?)?$/i)
    if(!match)return error('Нужны товар и количество')
    if(index.has(key(line)))return error('Совпадает с названием товара. Добавьте количество через ;')
    const candidates=index.get(key(match[1]))
    if(!candidates)return error('Не найдено «'+match[1]+'»')
    if(candidates.size!==1)return error('Несколько совпадений. Уточните артикул или штрихкод')
    const p=[...candidates][0]
    const amount=Math.round(Number(match[2].replace(',','.'))*1000)
    if(!amount||amount>99999999999999)return error('Проверьте количество')
    if(match[3]&&match[3].toLowerCase().replace('.','')!==p.unit.replace('.',''))return error('В карточке указано '+p.unit)
    if(!['кг','л'].includes(p.unit)&&amount%1000)return error('Нужно целое количество')
    const row=grouped.get(p.id)??{product:p,amount:0,available:Math.max(0,free.get(p.id)??0),count:0}
    row.amount+=amount
    row.count++
    if(row.amount>99999999999999)return error('Слишком большое общее количество')
    grouped.set(p.id,row)
  })
  if(grouped.size>1000)issues.push('Превышено ограничение в 1 000 товаров')
  return {issues,rows:[...grouped.values()]}
}
