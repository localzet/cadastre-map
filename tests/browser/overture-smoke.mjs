import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {server} from '../../gateway/server.mjs';
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try {
 browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:800}});
 page.on('pageerror',e=>console.error('page error:',e.message));
 // Simulate unavailable NSPD. Overture should still load real public tiles.
 await page.route('**/api/aeggis/**',route=>route.abort());
 await page.route('**/api/geoportal/**',route=>route.abort());
 await page.goto(base+'/#lat=47.225995&lon=39.706253&z=16',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>/фрагментов|Overture недоступен/.test(document.querySelector('#overtureStatus')?.textContent||''),{},{timeout:90000});
 const state=await page.locator('#overtureStatus').innerText();
 console.log(state);
 assert.match(state,/:[ ]+[1-9][0-9]* фрагментов; 0 ошибок тайлов/);
 assert.equal(await page.locator('#count').innerText(),'Векторных объектов: 0');
 await page.locator('#export').click();
 assert.match(await page.locator('#status').innerText(),/Нет векторных объектов/);
 await page.locator('#overture').uncheck();
 assert.equal(await page.locator('#overtureStatus').innerText(),'Выключено');
 await page.locator('#demo').selectOption('region');
 await page.waitForFunction(()=>/z[3-8]$/.test(document.querySelector('#coords')?.textContent||''));
} finally {
 await browser?.close();
 await new Promise(resolve=>server.close(resolve));
}
