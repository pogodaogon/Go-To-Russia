// Read-only review of the deployed UI. Login and logout are the only allowed writes.
const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const origin=new URL(process.env.QA_ORIGIN).origin
assert(origin.startsWith('https://') && process.env.QA_PASSWORD)
;(async()=>{
 const browser=await chromium.launch()
 try{
  const page=await browser.newPage({viewport:{width:1366,height:850}})
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'nx-review-'))
  console.log(dir)
  const errors=[]
  page.setDefaultTimeout(10000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('response',r=>{if(r.status()>=400)errors.push([r.status(),r.url()])})
  await page.route('**/*',r=>{
    const url=new URL(r.request().url())
    if(url.origin!==origin||(r.request().method()!=='GET'&&!['/api/auth/login','/api/auth/logout'].includes(url.pathname))){
      errors.push(url.pathname);return r.abort()
    }
    return r.continue()
  })
  await page.goto(origin)
  await page.locator('input[autocomplete=username]').fill('admin')
  await page.locator('input[type=password]').fill(process.env.QA_PASSWORD)
  await page.getByRole('button',{name:'Войти',exact:true}).click()
  await page.locator('aside').waitFor()
  let n=0
  let sku
  for(const name of ['Обзор','Товары','Склад','Контрагенты','Штрихкоды','Импорт','Документы','Приемка','Отгрузка','Перемещения','Списание','Инвентаризация','Резервы заказов','Аналитика','Отчеты','Журнал действий','Настройки']){
    await page.locator('aside').getByTitle(name,{exact:true}).click()
    if(name==='Товары'){
      sku=await page.locator('main tbody td.mono').first().evaluate(td=>td.firstChild.textContent)
      await page.locator('main tbody tr').first().getByText('Изменить').click()
      await page.getByText('Отмена',{exact:true}).click()
      await page.getByText('Добавить товар',{exact:true}).click()
      assert.equal(await page.getByLabel('Внутренний артикул').inputValue(),'')
      await page.keyboard.press('Escape')
    }
    if(name==='Документы'){
      await page.getByText('Заказ из текста').click()
      await page.locator('.quick-order textarea').fill('NX-QA-UNKNOWN 3\nТест 0')
      await page.locator('.quick-order [role=alert]').waitFor()
      await page.locator('.quick-order textarea').fill(sku+' 1\n'+sku+'\t2')
      await page.locator('.quick-order tbody tr').first().waitFor()
      assert.equal(await page.locator('.quick-order tbody tr').count(),1)
      assert.match(await page.locator('.quick-order tbody td').nth(1).innerText(),/^3 /)
    }
    await page.waitForTimeout(1000)
    await page.screenshot({path:path.join(dir,n++ +'.png')})
    console.log(name,await page.locator('.dialog h2,main h1').last().innerText(),await page.locator('.sec-error:visible').count())
    if(await page.locator('.overlay').count())await page.keyboard.press('Escape')
  }
  await page.getByRole('button',{name:'Выйти',exact:true}).first().click()
  await page.locator('input[autocomplete=username]').waitFor()
  assert.deepEqual(errors,[])
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
