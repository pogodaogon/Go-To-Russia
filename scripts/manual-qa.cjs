// Run only against an isolated copy of the database on port 18000 and Vite on 15173.
// Point QA_PLAYWRIGHT at the installed playwright package and set QA_PASSWORD.
const { chromium } = require(process.env.QA_PLAYWRIGHT || 'playwright');
const fs = require('fs');
(async () => {
  const browser = await chromium.launch({executablePath: process.env.QA_BROWSER, headless: true});
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  if(!process.env.QA_PASSWORD) throw Error('Set QA_PASSWORD for the isolated test account');
  const login = await fetch('http://127.0.0.1:18000/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:process.env.QA_USERNAME||'admin',password:process.env.QA_PASSWORD})});
  const auth = await login.json();
  if (!auth.access_token) throw Error('Login failed: '+JSON.stringify(auth));
  await context.addInitScript(token=>localStorage.setItem('nexora-token',token),auth.access_token);
  await context.route('http://127.0.0.1:15173/api/**', async route=>{
    const url=route.request().url().replace(':15173',':18000');
    await route.fulfill({response:await route.fetch({url})});
  });
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400) errors.push(r.status()+' '+r.url())});
  await page.goto('http://127.0.0.1:15173/');
  try { await page.getByText('Обзор склада',{exact:true}).first().waitFor({timeout:8000}); }
  catch(e){console.log('START',await page.locator('body').innerText(),JSON.stringify(errors));await browser.close();throw e}
  await page.screenshot({path:require('path').join(require('os').tmpdir(),'nexora-qa-desktop.png')});
  for(const name of ['Обзор','Товары','Склад','Контрагенты','Штрихкоды','Импорт','Документы','Приемка','Отгрузка','Перемещения','Списание','Инвентаризация','Резервы заказов','Аналитика','Отчеты','Журнал действий','Настройки']){
    try {
      await page.locator('aside').getByTitle(name,{exact:true}).click({timeout:3000});
      await page.waitForTimeout(300);
      console.log(name, 'OPEN', (await page.locator('h1,h2').allTextContents()).slice(0,4).join(' | '));
      const close=page.locator('.overlay').getByRole('button',{name:/закрыть|отмена/i}).first();
      if(await close.isVisible()) await close.click();
      else if(await page.locator('.overlay').count()) await page.keyboard.press('Escape');
    }catch(e){console.log(name,'FAIL',e.message.slice(0,180));await page.keyboard.press('Escape')}
  }
  console.log('ERRORS',JSON.stringify(errors));
  await page.locator('aside').getByTitle('Товары',{exact:true}).click();
  await page.getByRole('button',{name:'Добавить товар'}).click();
  const sku='QA-'+Date.now();
  await page.getByLabel('Наименование',{exact:true}).fill('Тестовый товар QA');
  await page.getByLabel('Внутренний артикул').fill(sku);
  await page.getByLabel('Минимальный остаток').fill('2');
  await page.getByRole('button',{name:'Создать товар'}).click();
  await page.locator('.overlay').waitFor({state:'hidden'});
  await page.getByText('Тестовый товар QA',{exact:true}).first().waitFor();
  await page.getByRole('button',{name:'Добавить товар'}).click();
  await page.getByLabel('Наименование',{exact:true}).fill('Дубликат QA');
  await page.getByLabel('Внутренний артикул').fill(sku);
  await page.getByRole('button',{name:'Создать товар'}).click();
  await page.locator('.form-message, .dialog .error, .dialog [role="alert"]').first().waitFor({timeout:5000});
  await page.keyboard.press('Escape');
  await page.locator('aside').getByTitle('Приемка',{exact:true}).click();
  const productId=await page.locator('.overlay select').first().locator('option').filter({hasText:sku}).getAttribute('value');
  await page.locator('.overlay select').first().selectOption(productId);
  await page.getByLabel('Количество',{exact:true}).fill('10');
  await page.getByRole('button',{name:'Провести операцию'}).click();
  await page.locator('.overlay').waitFor({state:'hidden'});
  await page.locator('aside').getByTitle('Отгрузка',{exact:true}).click();
  await page.locator('.overlay select').first().selectOption(productId);
  await page.getByLabel('Количество',{exact:true}).fill('99999');
  await page.getByRole('button',{name:'Провести операцию'}).click();
  await page.locator('.form-message').waitFor();
  console.log('REJECT OVERSELL',await page.locator('.form-message').innerText());
  await page.getByLabel('Количество',{exact:true}).fill('3');
  await page.getByRole('button',{name:'Провести операцию'}).click();
  await page.locator('.overlay').waitFor({state:'hidden'});
  console.log('PRODUCT RECEIPT SHIPMENT OK');
  await page.keyboard.press('Control+k');
  console.log('SEARCH',await page.locator('.overlay').count());
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:require('path').join(require('os').tmpdir(),'nexora-qa-mobile.png')});
  console.log('MOBILE width',await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth})));
  await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
