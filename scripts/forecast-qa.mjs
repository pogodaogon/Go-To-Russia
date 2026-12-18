import assert from 'node:assert/strict'
import {horizon,estimate,workdays,coverage} from '../frontend/src/forecastMath.ts'
for(const [q,n] of [['Что закупить на месяц?',30],['На сколько дней хватит воды на месяц?',30],['на 2 месяца',60],['на две недели',14],['на 14 дней',14],['на сколько дней хватит воды?',7]])assert.equal(horizon(q,7),n)
const monday=4
assert.equal(estimate(4,[4],30,7,4).rate,0)
assert.equal(estimate(4,[4,4,4],30,7,15).rate,0)
assert.equal(estimate(4,[4,5,6],30,7,13).rate,3)
assert.equal(estimate(4,[4,5,6],30,5,17).rate,3)
assert.equal(estimate(4,[4,5,9],30,5,17).rate,0)
for(const week of [5,6,7])for(let i=0;i<7;i++)for(let n=1;n<80;n++){
  const start=monday+i
  const days=coverage(start,n,1,week)
  assert.equal(workdays(start,days,week),n)
  assert.equal(workdays(start,days+1,week),n+1)
}
console.log('OK: periods, sample thresholds, weekends, 1659 coverage cases')
