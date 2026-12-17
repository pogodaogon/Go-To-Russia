// Requires the isolated QA servers described in QA.md.
const {chromium}=require(process.env.QA_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch();
 try {
  const login=await fetch('http://127.0.0.1:18000/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:process.env.QA_USERNAME||'admin',password:process.env.QA_PASSWORD})});
  const {access_token:token}=await login.json(); assert(token,'QA login');
  const ctx=await browser.newContext({acceptDownloads:true});
  await ctx.addInitScript(t=>localStorage.setItem('nexora-token',t),token);
  await ctx.route('http://127.0.0.1:15173/api/**',async r=>r.fulfill({response:await r.fetch({url:r.request().url().replace(':15173',':18000')})}));
  const p=await ctx.newPage(); const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('dialog',d=>d.accept());
  const nav=async name=>p.locator('aside').getByTitle(name,{exact:true}).click();
  const button=async name=>p.getByRole('button',{name,exact:true}).click();
  await p.goto('http://127.0.0.1:15173/');
  await p.getByText('Обзор склада',{exact:true}).waitFor();
  await nav('Товары'); await button('Добавить товар');
  const sku='EXT-'+Date.now();
  const productName='Проверка документов '+sku;
  await p.getByLabel('Наименование',{exact:true}).fill(productName);
  await p.getByLabel('Внутренний артикул').fill(sku);
  await button('Создать товар'); await p.locator('.overlay').waitFor({state:'hidden'});
  await nav('Документы'); await button('Создать');
  await p.locator('.doc-item select').first().selectOption({label:sku+' · '+productName});
  await p.locator('.doc-item').getByLabel(/Количество/).fill('12');
  await button('Добавить позицию');
  await p.locator('.doc-item').nth(1).locator('select').first().selectOption({label:sku+' · '+productName});
  await p.locator('.doc-item').nth(1).getByLabel(/Количество/).fill('3');
  await button('Сохранить черновик');
  await p.getByRole('button',{name:'Провести',exact:true}).waitFor();
  await button('Провести');
  await p.getByRole('button',{name:'Создать исправление',exact:true}).waitFor();
  const pdf=p.waitForEvent('download'); await button('Скачать PDF для печати');
  assert((await pdf).suggestedFilename().endsWith('.pdf'));
  console.log('Документы: две строки, черновик, проведение, PDF — OK');
  await nav('Импорт');
  const csv='Артикул;Наименование\r\nIMP-'+Date.now()+';Импорт QA\r\n';
  await p.getByLabel('Файл импорта').setInputFiles({name:'qa.csv',mimeType:'text/csv',buffer:Buffer.from('\uFEFF'+csv)});
  await button('Проверить файл');
  await p.getByRole('button',{name:/Импортировать ·/}).waitFor();
  await p.getByRole('button',{name:/Импортировать ·/}).click();
  await p.getByText(/Импорт завершён/).waitFor();
  console.log('Импорт CSV: просмотр и запись — OK');
  await p.getByLabel('Файл импорта').setInputFiles({name:'invalid.csv',mimeType:'text/csv',buffer:Buffer.from('Артикул;Наименование\r\n;Без артикула\r\n')});
  await button('Проверить файл');
  await p.getByRole('button',{name:'Отчёт об ошибках'}).waitFor();
  for(const mode of ['Адреса хранения','Контрагенты','Обновление цен','Начальные остатки']){
    await p.locator('.security nav').getByRole('button',{name:mode,exact:true}).click();
    const dl=p.waitForEvent('download'); await button('Шаблон XLSX');
    assert((await dl).suggestedFilename().endsWith('.xlsx'));
  }
  await p.locator('.security nav').getByRole('button',{name:'Товары',exact:true}).click();
  const xlsx=require('node:child_process').execFileSync(process.env.QA_PYTHON||'backend/.venv/Scripts/python.exe',['-c',
    "import io,sys; from openpyxl import Workbook; w=Workbook(); s=w.active; s.append(['Артикул','Наименование']); s.append(['XLS-"+Date.now()+"','Импорт Excel QA']); b=io.BytesIO(); w.save(b); sys.stdout.buffer.write(b.getvalue())"]);
  await p.getByLabel('Файл импорта').setInputFiles({name:'qa.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:xlsx});
  await button('Проверить файл');
  await p.getByRole('button',{name:/Импортировать ·/}).click();
  await p.getByText(/Импорт завершён/).waitFor();
  await nav('Штрихкоды');
  await p.getByPlaceholder('Поиск по названию или коду').fill(sku);
  await p.getByRole('checkbox',{name:productName}).check();
  await button('Присвоить недостающие коды');
  await p.getByText(/Присвоено кодов/).waitFor();
  const items=await (await fetch('http://127.0.0.1:18000/api/products',{headers:{Authorization:'Bearer '+token}})).json();
  const barcode=items.find(x=>x.sku===sku).barcode; assert(barcode);
  await p.getByLabel('Сканер').fill(barcode); await p.getByLabel('Сканер').press('Enter');
  await p.getByRole('status').filter({hasText:productName}).waitFor();
  const labelPdf=p.waitForEvent('download'); await p.getByRole('button',{name:/PDF для печати/}).click();
  assert((await labelPdf).suggestedFilename().endsWith('.pdf'));
  console.log('Импорт XLSX, генерация и сканирование кода, PDF этикетки — OK');
  await nav('Склад');
  const warehouse='QA'+Date.now();
  await p.getByLabel('Склад',{exact:true}).fill(warehouse);
  await p.getByLabel('Стеллаж',{exact:true}).fill('R1');
  await p.getByLabel('Полка',{exact:true}).fill('S1');
  await p.getByLabel('Ячейка',{exact:true}).fill('B1');
  await button('Добавить адрес');
  await p.getByText(/R1-S1-B1/).first().waitFor();
  await nav('Документы');
  await p.getByLabel('Вид нового документа').selectOption('transfer');
  await button('Создать');
  const line=p.locator('.doc-item').first();
  await line.locator('select').nth(0).selectOption(await line.locator('select').nth(0).locator('option').filter({hasText:sku}).getAttribute('value'));
  await line.getByLabel(/Количество/).fill('3');
  for(const [label,pattern] of [['Откуда',/MAIN-UNASSIGNED/],['Куда',new RegExp(warehouse)]]){
    const sel=line.locator('select').nth(label==='Откуда'?1:2);
    await sel.selectOption(await sel.locator('option').filter({hasText:pattern}).getAttribute('value'));
  }
  await button('Сохранить черновик');
  await p.getByRole('button',{name:'Провести',exact:true}).waitFor();
  await button('Провести');
  await p.getByRole('button',{name:'Создать исправление',exact:true}).waitFor();
  await button('Создать исправление');
  await button('Сохранить черновик');
  await p.getByRole('button',{name:'Провести исправление',exact:true}).waitFor();
  await button('Провести исправление');
  await p.getByRole('button',{name:'Создать исправление',exact:true}).waitFor();
  await nav('Инвентаризация');
  const zone=p.locator('.toolbar select').nth(1);
  await zone.selectOption(await zone.locator('option').filter({hasText:warehouse}).getAttribute('value'));
  await button('Загрузить ведомость');
  await p.locator('table input[type=number]').first().waitFor();
  const count=p.locator('table input[type=number]');
  for(let i=0;i<await count.count();i++) await count.nth(i).fill('3');
  await p.getByRole('button',{name:/Провести ведомость/}).click();
  await p.getByText(/Пересчитано строк/).waitFor();
  console.log('Перемещение и ведомость инвентаризации — OK');
  await nav('Контрагенты'); await button('Добавить контрагента');
  const party='Заказчик '+sku;
  await p.getByLabel('Наименование',{exact:true}).fill(party);
  await p.locator('.dialog select').selectOption('customer');
  await button('Сохранить'); await p.getByText(party,{exact:true}).waitFor();
  await p.getByText(party,{exact:true}).click();
  await p.getByText('История: '+party,{exact:true}).waitFor();
  await nav('Документы');
  await p.getByLabel('Вид нового документа').selectOption('sales_order');
  await button('Создать');
  await p.locator('.doc-fields select').first().selectOption({label:party});
  await p.locator('.doc-item select').first().selectOption({label:sku+' · '+productName});
  await p.locator('.doc-item').getByLabel(/Количество/).fill('1');
  await button('Сохранить черновик');
  await p.getByRole('button',{name:'Провести',exact:true}).waitFor(); await button('Провести');
  await p.getByRole('button',{name:'Расходная накладная',exact:true}).waitFor();
  await button('Расходная накладная');
  const source=p.locator('.doc-item select').nth(1);
  await source.selectOption(await source.locator('option').filter({hasText:/MAIN-UNASSIGNED/}).getAttribute('value'));
  await button('Сохранить черновик');
  await p.getByRole('button',{name:'Провести',exact:true}).waitFor(); await button('Провести');
  await p.getByRole('button',{name:'Создать исправление',exact:true}).waitFor();
  console.log('Контрагент, заказ, связанная отгрузка и исправление — OK');
  await nav('Товары'); await button('Добавить товар');
  const serialSku='SER-'+Date.now();
  await p.getByLabel('Наименование',{exact:true}).fill('Серийный QA '+serialSku);
  await p.getByLabel('Внутренний артикул').fill(serialSku);
  await p.getByLabel('Учитывать срок годности').check();
  await p.getByLabel('Учитывать серийные номера').check();
  await button('Создать товар'); await p.locator('.overlay').waitFor({state:'hidden'});
  await nav('Приемка');
  const serialSelect=p.locator('.overlay select').first();
  await serialSelect.selectOption(await serialSelect.locator('option').filter({hasText:serialSku}).getAttribute('value'));
  await p.getByLabel('Количество',{exact:true}).fill('2');
  await p.getByLabel('Номер партии').fill('LOT-'+serialSku);
  const expiry=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  await p.getByLabel('Срок годности').fill(expiry);
  await p.getByLabel('Серийные номера').fill(serialSku+'-1\n'+serialSku+'-2');
  await button('Провести операцию'); await p.locator('.overlay').waitFor({state:'hidden'});
  const batches=await (await fetch('http://127.0.0.1:18000/api/batches?expiring_days=30',{headers:{Authorization:'Bearer '+token}})).json();
  assert(batches.some(b=>b.batch_number==='LOT-'+serialSku));
  await nav('Журнал действий');
  await p.getByPlaceholder('Поиск по журналу').fill(serialSku);
  await p.getByText('Создан товар '+serialSku,{exact:true}).waitFor();
  const audit=async(q,offset=0)=>await (await fetch('http://127.0.0.1:18000/api/audit?'+new URLSearchParams({q,offset:String(offset),limit:'2'}),{headers:{Authorization:'Bearer '+token}})).json();
  const found=await audit(serialSku.toLowerCase());
  assert(found.some(r=>r.details.includes(serialSku)));
  const first=await audit(''),second=await audit('',2);
  assert(first.length===2&&second.length===2&&first[0].id!==second[0].id);
  await nav('Списание');
  const writeSelect=p.locator('.overlay select').first();
  await writeSelect.selectOption(await writeSelect.locator('option').filter({hasText:sku}).getAttribute('value'));
  await p.getByLabel('Количество',{exact:true}).fill('1');
  const sourceSelect=p.locator('.overlay select').nth(1);
  await sourceSelect.selectOption(await sourceSelect.locator('option').filter({hasText:/MAIN-UNASSIGNED/}).getAttribute('value'));
  await button('Провести операцию'); await p.locator('.overlay').waitFor({state:'hidden'});
  console.log('Серийный учёт, срок партии, предупреждение и журнал — OK');
  await nav('Резервы заказов');
  const reserveSelect=p.locator('.count-form select').first();
  await reserveSelect.selectOption(await reserveSelect.locator('option').filter({hasText:productName}).getAttribute('value'));
  await p.getByLabel('Заказ клиента').fill('QA-order');
  await p.getByLabel('Количество',{exact:true}).fill('2');
  await button('Зарезервировать');
  await p.getByRole('button',{name:'Освободить',exact:true}).first().waitFor();
  await nav('Документы')
  await button('Заказ из текста')
  const paste=p.locator('.quick-order textarea')
  await paste.fill(sku+' 4\n'+barcode+'\t10\n'+productName+' 1 шт.')
  const preview=p.locator('.quick-order tbody tr')
  await preview.first().waitFor()
  assert.equal(await preview.count(),1)
  // Receipt 15, shipment 1, writeoff 1, reserved 2.
  assert.deepEqual((await preview.locator('td').allTextContents()).slice(1),['15 шт.','11','11','4'])
  await p.locator('.quick-order .primary').click()
  assert.equal(await p.locator('.doc-item input[type=number]').first().inputValue(),'11')
  await button('К реестру')
  await paste.fill(sku+' 1')
  await p.locator('.quick-order .primary').click()
  const origin=p.locator('.doc-item select').nth(1)
  await origin.selectOption(await origin.locator('option').filter({hasText:'MAIN-UNASSIGNED'}).getAttribute('value'))
  await button('Сохранить черновик')
  await button('Провести')
  await p.getByRole('button',{name:'Создать исправление',exact:true}).waitFor()
  await button('К реестру')
  await button('Заказ из текста')
  assert.equal(await paste.inputValue(),'')
  console.log('Заказ из текста: свободный остаток, дубли, дефицит, возврат, проведение, очистка — OK')
  await nav('Резервы заказов')
  await p.getByRole('button',{name:'Освободить',exact:true}).first().click();
  await p.getByText('Снят',{exact:true}).first().waitFor();
  console.log('Адрес хранения, резерв и освобождение — OK');
  await nav('Аналитика');
  await button('Рассчитать');
  for(const tab of ['Спрос и ABC','Закупки','Без отгрузок','Списания','Поставщики','Склады']){
    await p.getByRole('button',{name:tab,exact:true}).click();
    assert.equal(await p.getByRole('button',{name:tab,exact:true}).getAttribute('aria-pressed'),'true');
  }
  await nav('Обзор');
  await p.getByRole('button',{name:/Уведомления/}).click();
  await p.getByRole('dialog',{name:'Уведомления'}).waitFor();
  await p.getByRole('button',{name:'Закрыть'}).click();
  await nav('Отчеты');
  for(const name of ['Остатки CSV','ОСВ CSV','Excel','Экспорт PDF']){
   const dl=p.waitForEvent('download',{timeout:8000});
   await p.getByRole('button',{name,exact:true}).click();
   console.log('Экспорт',name,(await dl).suggestedFilename());
  }
  await nav('Настройки'); await button('Сотрудники'); await button('Добавить сотрудника');
  const observerPassword=require('node:crypto').randomBytes(24).toString('hex');
  const username='qa-observer-'+Date.now();
  await p.getByLabel('Логин',{exact:true}).fill(username);
  await p.locator('input[name=password]').fill(observerPassword);
  await p.locator('select').filter({has:p.locator('option[value="observer"]')}).selectOption('observer');
  await button('Сохранить');
  await p.getByText(username,{exact:false}).first().waitFor();
  const response=await fetch('http://127.0.0.1:18000/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:observerPassword})});
  const observer=await response.json(); assert(observer.access_token);
  const forbidden=await fetch('http://127.0.0.1:18000/api/products',{method:'POST',headers:{Authorization:'Bearer '+observer.access_token,'Content-Type':'application/json'},body:JSON.stringify({sku:'FORBIDDEN',name:'Forbidden'})});
  assert.equal(forbidden.status,403);
  const observerCtx=await browser.newContext();
  await observerCtx.addInitScript(t=>localStorage.setItem('nexora-token',t),observer.access_token);
  let closingViewer=false;
  await observerCtx.route('http://127.0.0.1:15173/api/**',async r=>{
    try {const response=await r.fetch({url:r.request().url().replace(':15173',':18000')});
      await r.fulfill({status:response.status(),headers:response.headers(),body:await response.body()})}
    catch(e){if(!closingViewer)throw e}
  });
  const viewer=await observerCtx.newPage(); await viewer.goto('http://127.0.0.1:15173/');
  await viewer.locator('aside').getByTitle('Товары',{exact:true}).click();
  assert.equal(await viewer.getByRole('button',{name:'Добавить товар'}).isVisible(),false);
  await viewer.locator('aside').getByTitle('Склад',{exact:true}).click();
  assert.equal(await viewer.getByRole('button',{name:'Добавить адрес'}).isVisible(),false);
  closingViewer=true; await observerCtx.close();
  const loginCtx=await browser.newContext();
  let closingLogin=false;
  await loginCtx.route('http://127.0.0.1:15173/api/**',async r=>{
    try {const response=await r.fetch({url:r.request().url().replace(':15173',':18000')});
      await r.fulfill({status:response.status(),headers:response.headers(),body:await response.body()})}
    catch(e){if(!closingLogin)throw e}
  });
  const loginPage=await loginCtx.newPage(); await loginPage.goto('http://127.0.0.1:15173/');
  await loginPage.getByLabel('Логин',{exact:true}).fill(username);
  await loginPage.getByLabel('Пароль',{exact:true}).fill(observerPassword);
  await loginPage.getByRole('button',{name:'Войти',exact:true}).click();
  await loginPage.getByText('Обзор склада',{exact:true}).waitFor();
  await loginPage.setViewportSize({width:390,height:844});
  await loginPage.getByRole('button',{name:'Открыть меню'}).click();
  await loginPage.locator('aside').getByTitle('Товары',{exact:true}).click();
  await loginPage.getByRole('heading',{name:'Товары',exact:true}).waitFor();
  await loginPage.getByRole('button',{name:'Открыть меню'}).click();
  await loginPage.getByRole('button',{name:'Выйти',exact:true}).click();
  await loginPage.getByLabel('Логин',{exact:true}).waitFor();
  closingLogin=true; await loginCtx.close();
  console.log('Вход, выход и мобильная навигация — OK');
  await button('Резервные копии'); await button('Создать копию');
  await p.getByText('Копия создана',{exact:true}).waitFor();
  await button('Сессии');
  await p.getByText(/Текущая сессия/).first().waitFor();
  console.log('Списание, поиск и страницы аудита, копия и сессии — OK');
  console.log('Сотрудник, вход и запрет записи наблюдателю — OK');
  assert.deepEqual(errors,[]);
  const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  const copies=await (await fetch('http://127.0.0.1:18000/api/backups',{headers})).json();
  const copy=copies.find(c=>!c.file.includes('-auto-')&&!c.file.includes('-before-restore-')); assert(copy);
  const restore=await fetch('http://127.0.0.1:18000/api/backups/restore',{method:'POST',headers,body:JSON.stringify({file:copy.file})});
  assert.equal(restore.status,200,await restore.text());
  const expired=await fetch('http://127.0.0.1:18000/api/auth/me',{headers}); assert.equal(expired.status,401);
  console.log('Восстановление тестовой копии и завершение сессий — OK');
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
