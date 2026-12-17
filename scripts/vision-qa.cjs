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
  const products=[
   {id:1,name:'Мука',unit:'кг',sku:'A1',barcode:'001',quantity:6,sale_price:'20'},
   {id:2,name:'Чай',unit:'шт.',sku:'B2',quantity:4,sale_price:'50'}]
  const fixtures={'auth/me':{username:'qa',role:'sales',finance:true},products,
    locations:[{id:1,warehouse:'Центр',code:'Центр-A-1-1',rack:'A',shelf:'1',bin:'1'},{id:2,warehouse:'Юг',code:'Юг'}],
    'stock/by-location':[{product_id:1,quantity:6,location_id:1},{product_id:2,quantity:4,location_id:2}],
    reservations:[{product_id:1,status:'active',quantity:'2'}]}
  await p.addInitScript(()=>localStorage.setItem('nexora-token','test'))
  await p.route('**/*',r=>{
   const url=new URL(r.request().url())
   if(r.request().method()!=='GET')writes.push(url.pathname)
   if(url.pathname.startsWith('/api/'))return r.fulfill({json:fixtures[url.pathname.slice(5)]||[]})
   return r.fulfill({path:path.join(__dirname,'../frontend/dist',url.pathname==='/'?'index.html':url.pathname)})
  })
  await p.goto('http://localhost/')
  await p.locator('aside').getByTitle('3D-склад').click()
  await p.locator('.vx-list button').first().click()
  await p.getByText('Мука · 6 кг').waitFor()
  await p.getByText('Есть активный резерв').waitFor()
  await p.locator('.vx-bar select').selectOption({label:'Юг'})
  await p.locator('.vx-list button').click()
  await p.getByText('Чай · 4 шт.').waitFor()
  await p.getByText('Деморежим').click()
  await p.getByTitle('Общий вид').click()
  const canvas=p.locator('.vx-scene canvas')
  await p.waitForTimeout(450)
  if(process.env.VISION_SHOT)await p.screenshot({path:process.env.VISION_SHOT})
  assert.equal(await p.locator('.vx-list button').count(),48)
  const search=p.locator('.vx-side input')
  await search.fill('DEMO-101')
  await search.press('Enter')
  await p.getByText('Сахар · 13 упак.').waitFor()
  await p.getByTitle('Общий вид').click()
  const rect=await canvas.boundingBox()
  for(let i=0;i<6&&!await p.locator('.vx-detail').count();i++)
    await canvas.click({position:{x:rect.width*(.3+i*.06),y:rect.height*.5}})
  assert.equal(await p.locator('.vx-detail').count(),1)
  await p.setViewportSize({width:390,height:850})
  await p.getByTitle('Приблизить',{exact:true}).click()
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await p.getByText('К моим складам').click()
  assert.deepEqual(errors,[])
  assert.deepEqual(writes,[])
  console.log('OK: warehouse, stock, reservations, demo, search, picking, mobile')
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1})
