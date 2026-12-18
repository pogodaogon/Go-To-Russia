import {useState} from 'react'
export function useCalendar(account:string){
  const key='nx-week:'+account
  const stored=Number(sessionStorage.getItem(key))
  const [week,choose]=useState([5,6,7].includes(stored)?stored:7)
  const calendar=<label className="nx-week">График расхода
    <select value={week} onChange={e=>{choose(+e.target.value);sessionStorage.setItem(key,e.target.value)}}>
      <option value="7">Ежедневно</option><option value="5">Пн – Пт</option><option value="6">Пн – Сб</option>
    </select>
  </label>
  return {week,calendar}
}
