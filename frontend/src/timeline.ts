import type {MovementRow} from './ui'
export type EventRow=Pick<MovementRow,'id'|'kind'|'created_at'|'sku'|'product'|'quantity'|'source_location_id'|'destination_location_id'|'actor'>
export const actions:Record<string,string>={production_transfer:'Передача в цех',production_return:'Возврат из цеха',production_output:'Выпуск',receipt:'Приёмка',shipment:'Отгрузка',transfer:'Перемещение',opening:'Начальный остаток',writeoff:'Списание',adjustment:'Пересчёт',reversal:'Сторно',customer_return:'Возврат покупателя',supplier_return:'Возврат поставщику'}
export function stamp(value:string){
  return new Date(/(Z|[+-]\d\d:\d\d)$/.test(value)?value:value+'Z')
}
export type Amount={sku:string,quantity:number}
export function rewind<T extends Amount>(rows:{id:number,items:T[]}[],events:EventRow[],cursor:number,catalog:Map<string,T>){
  const stock=new Map(rows.map(r=>[r.id,new Map(r.items.map(p=>[p.sku,p]))]))
  let incomplete=false
  for(let i=events.length-1;i>=cursor;i--){
    const e=events[i]
    function change(id:number|null|undefined,delta:number){
      if(!id)return
      const bins=stock.get(id)
      if(!bins)return
      const item=catalog.get(e.sku)
      const quantity=Math.round(((bins.get(e.sku)?.quantity||0)+delta)*1000)/1000
      if(!item||quantity<0){incomplete=true;return}
      if(quantity===0)bins.delete(e.sku)
      else bins.set(e.sku,{...item,quantity})
    }
    change(e.destination_location_id,-Number(e.quantity))
    change(e.source_location_id,Number(e.quantity))
  }
  return {stock,incomplete}
}
