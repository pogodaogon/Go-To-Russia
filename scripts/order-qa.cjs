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
  const fixtures={'auth/me':{username:'qa',role:'sales',finance:true},products,
    reservations:[{product_id:1,status:'active',quantity:'2'}]}
  await p.addInitScript(()=>localStorage.setItem('nexora-token','test'))
  await p.route('**/*',r=>{
   const url=new URL(r.request().url())
   if(r.request().method()!=='GET')writes.push(url.pathname)
   if(url.pathname.startsWith('/api/'))return r.fulfill({json:fixtures[url.pathname.slice(5)]||[]})
   return r.fulfill({path:path.join(__dirname,'../frontend/dist',url.pathname==='/'?'index.html':url.pathname)})
  })
  await p.goto('http://localhost/')
  await p.locator('aside').getByTitle('Документы').click()
  await p.getByText('Заказ из текста').click()
  const input=p.locator('.quick-order textarea')
  const go=p.locator('.quick-order .primary')
  for(const invalid of ['нет 1','B2 1,5','B2 2 кг','B2 0','B2 -1']){
    await input.fill('A1 2\n'+invalid)
    assert(await go.isDisabled(),invalid)
  }
  await input.fill('A1\t2,5\n001 3 кг\nЧай 2')
  assert.equal(await p.locator('.quick-order tbody tr').count(),2)
  assert.equal(await p.locator('.quick-order .negative').innerText(),'1.5')
  await go.click()
  assert.deepEqual(await p.locator('.doc-item input[type=number]:first-child').evaluateAll(es=>es.map(e=>e.value)),['4','20','2','50'])
  assert.deepEqual(writes,[])
  console.log('OK: validation, matching, aggregation, reservations, partial shipment, no writes')
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
