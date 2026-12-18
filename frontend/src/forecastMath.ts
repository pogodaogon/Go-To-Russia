export function horizon(text:string,fallback:number){
  const q=text.toLowerCase().replace(/ё/g,'е').replace(/сколько\s+(дней|суток)/g,'сколько')
  const m=q.match(/(?:^|\s)(?:(-?\d+(?:[.,]\d+)?|один|одну|два|две|три|четыре)\s*)?(месяц[а-я]*|недел[а-я]*|сут[а-я]*|дн[яейи]*|день)(?=[\s?.,!]|$)/)
  if(!m)return fallback
  const n=({один:1,одну:1,два:2,две:2,три:3,четыре:4} as Record<string,number>)[m[1]]??Number((m[1]||'1').replace(',','.'))
  if(!m[1]&&/дн|сут/.test(m[2])&&!/на (день|сутки)/.test(q))return fallback
  return n*(m[2].startsWith('мес')?30:m[2].startsWith('нед')?7:1)
}
export function localDay(d:Date){
  return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000
}
export function workdays(start:number,length:number,week:number){
  let count=Math.floor(length/7)*week
  for(let i=0;i<length%7;i++)if((start+i+3)%7<week)count++
  return count
}
// Calendar days before the first working day the stock cannot cover.
export function coverage(start:number,volume:number,rate:number,week:number){
  if(rate<=0||volume<=0)return 0
  const shifts=Math.floor(volume/rate+1e-9)
  let days=Math.floor(shifts/week)*7
  for(let i=0;i<7&&workdays(start,days+1,week)<=shifts;i++)days++
  return days
}
export function estimate(first:number,dates:number[],amount:number,week:number,today:number){
  const start=Math.max(today-29,first)
  const span=workdays(start,Math.max(0,today-start+1),week)
  const active=new Set(dates.filter(d=>d>=start&&d<=today)).size
  const conflict=dates.some(d=>d>=start&&d<=today&&!workdays(d,1,week))
  const ok=span>=7&&active>=3&&!conflict&&amount>0
  const quality=conflict?'Расход в выходной · проверьте график':!ok?'Недостаточно данных':
    span>=20&&active>=10?'История достаточная':'Оценка предварительная'
  return {rate:ok?amount/span:0,quality,span,active}
}
