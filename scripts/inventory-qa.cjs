// Run after npm --prefix frontend run build. All requests are served from local fixtures.
const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright')
const assert=require('node:assert/strict')
const path=require('node:path')
;(async()=>{
 const b=await chromium.launch()
 try{
  const p=await b.newPage()
  p.setDefaultTimeout(5000)
  const writes=[]
  const products=[
   {id:1,name:'Мука',unit:'кг',sku:'A1',barcode:'001',quantity:6,sale_price:'20'},
   {id:2,name:'Чай',unit:'шт.',sku:'B2',quantity:4,sale_price:'50'}]
  const fixtures={'auth/me':{username:'qa',role:'admin',finance:true},products,'inventory/sheet':[{product_id:1,expected:'6',sku:'A1',name:'Мука',unit:'кг'}],
    reservations:[{product_id:1,status:'active',quantity:'2'}]}
  await p.addInitScript(()=>localStorage.setItem('nexora-token','test'))
  await p.route('**/*',r=>{
   const url=new URL(r.request().url())
   if(r.request().method()!=='GET'){writes.push(r.request().postDataJSON());return r.fulfill({status:409,json:{detail:'Остаток изменился'}})}
   if(url.pathname.startsWith('/api/'))return r.fulfill({json:fixtures[url.pathname.slice(5)]||[]})
   return r.fulfill({path:path.join(__dirname,'../frontend/dist',url.pathname==='/'?'index.html':url.pathname)})
  })
  await p.goto('http://localhost/')
  await p.locator('aside').getByTitle('Инвентаризация').click()
  await p.getByLabel('Товар',{exact:false}).filter({has:p.locator('option[value="1"]')}).first().selectOption('1')
  await p.getByText('Учтено в выбранной зоне',{exact:false}).waitFor()
  const actual=p.getByLabel('Фактическое количество')
  await actual.fill('5')
  const submit=actual.locator('xpath=ancestor::form').locator('button.primary')
  await submit.click()
  await p.getByText('Остаток изменился').waitFor()
  assert.equal(writes[0].expected,6)
  assert(await submit.isDisabled())
  await p.getByText('Обновить остаток').click()
  assert.equal(await actual.inputValue(),'')
  await p.getByText('Загрузить ведомость').click()
  await p.locator('td input').fill('5')
  await p.getByText('Провести ведомость').click()
  await p.getByText('Остаток изменился').waitFor()
  assert.equal(Number(writes[1].counts[0].expected),6)
  assert.equal(await p.locator('td input').inputValue(),'5')
  console.log('OK: quick count and sheet conflicts')
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1})
