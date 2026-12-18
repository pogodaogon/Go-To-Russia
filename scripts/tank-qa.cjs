// Run after npm --prefix frontend run build. All requests are served from local fixtures.
const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright')
const assert=require('node:assert/strict')
const path=require('node:path')
;(async()=>{
 const b=await chromium.launch({args:['--enable-unsafe-swiftshader']})
 try{
  const p=await b.newPage()
  p.setDefaultTimeout(5000)
  const writes=[],errors=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))})
  const products=['NX-ALK','NX-ACID','NX-WATER'].map((sku,id)=>({sku,id:id+1,name:['Щёлочь','Кислота','Вода'][id],quantity:[80,60,90][id],unit:'л'}))
  const now=new Date().toISOString()
  const fixtures={reservations:[{product_id:1,status:'active',quantity:10}],
    'production/expected-receipts':[{status:'open',product_id:1,remaining:12,unit:'л'}],
    'auth/me':{username:'qa',role:'admin',finance:true},products,
    counterparties:[{id:7,name:'Тестовый поставщик',kind:'supplier',inn:'1234567890'}],
    movements:[{id:1,product:'Щёлочь',sku:'NX-ALK',kind:'receipt',counterparty_id:7,quantity_delta:100,quantity:100,created_at:now},
      {id:2,product:'Щёлочь',sku:'NX-ALK',kind:'production_transfer',quantity_delta:-25,quantity:25,created_at:now},
      {id:3,product:'Щёлочь',sku:'NX-ALK',kind:'production_return',quantity_delta:5,quantity:5,created_at:now}],
    'production/orders':[{id:1,status:'completed',completed_at:now,materials:[{product_id:1,consumed_quantity:20},{product_id:3,consumed_quantity:60}]}]}
  await p.addInitScript(()=>localStorage.setItem('nexora-token','test'))
  await p.route('**/*',r=>{
   const url=new URL(r.request().url())
   if(r.request().method()!=='GET')writes.push(url.pathname)
   if(url.pathname.startsWith('/api/'))return r.fulfill({json:fixtures[url.pathname.slice(5)]||[]})
   return r.fulfill({path:path.join(__dirname,'../frontend/dist',url.pathname==='/'?'index.html':url.pathname)})
  })
  await p.goto('http://localhost/')
  await p.getByLabel('Цистерны · Вода').click()
  await p.locator('.liquid-plot button').first().click()
  await p.getByText('100 л',{exact:true}).waitFor()
  await p.getByText('Сейчас',{exact:true}).click()
  const alk=p.locator('.forecast article').first()
  await alk.getByText(/Недостаточно данных/).first().waitFor()
  assert.equal(await alk.locator('strong').count(),0)
  await alk.getByText(/Ожидается 12 л/).waitFor()
  await alk.getByText('Тестовый поставщик').waitFor()
  await p.getByLabel('Щёлочь расход').fill('10')
  await p.getByLabel('Щёлочь доставка').fill('9')
  await alk.getByText('Заказать сегодня · 140 л').waitFor()
  await alk.getByText(/не хватит 20 л/).waitFor()
  await p.locator('aside').getByTitle('Помощник').click()
  const question=p.getByLabel('Вопрос помощнику')
  await question.fill('На сколько дней хватит щелочи?')
  await question.press('Enter')
  await alk.getByText('Хватит на 7 полн. дн.').waitFor()
  assert.equal(await p.locator('.forecast article').count(),1)
  await question.fill('Сколько воды заказать на 10 дней?')
  await question.press('Enter')
  await p.getByLabel('Вода расход').fill('2')
  await p.getByLabel('Вода доставка').fill('2')
  await alk.getByText(/Заказать до .*20 л/).waitFor()
  for(const [text,days] of [['Что закупить на месяц?',30],['Сколько заказать кислоты на месяц?',30],['Что закупить на 2 недели?',14]]){
    await question.fill(text);await question.press('Enter')
    await p.waitForFunction(d=>document.querySelector('.forecast-head input')?.value===String(d),days)
  }
  await question.fill('На сколько дней хватит молотков?');await question.press('Enter')
  await p.locator('.forecast').waitFor({state:'detached'})
  await p.locator('aside').getByTitle('Цистерны').click()
  await p.getByText('25 %',{exact:true}).waitFor()
  await p.getByText('Израсходовано 20 л').waitFor()
  await p.locator('summary').filter({hasText:'Тестовый поставщик'}).click()
  await p.getByText('ИНН 1234567890',{exact:false}).waitFor()
  const slider=p.getByLabel('История цистерн')
  await slider.press('ArrowLeft')
  await p.getByText('75 л',{exact:true}).waitFor()
  await p.getByText('Показать пример').click()
  await slider.press('End')
  await p.setViewportSize({width:1440,height:1100})
  await p.waitForTimeout(1150)
  await p.locator('.tanks').screenshot({path:process.env.TEMP+'/nx-tanks.png'})
  await p.getByText('Вернуться к данным').click()
  await p.setViewportSize({width:390,height:850})
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log('OK: tanks, history, returns, ratios, suppliers, mobile')
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1})
