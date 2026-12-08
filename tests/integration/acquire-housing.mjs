// Public UI only; do not solve challenges, submit registration forms or log in.
import {chromium} from 'playwright';
import {writeFile,stat,unlink,mkdir} from 'node:fs/promises';
const source=process.argv[2]==='official'?'https://dom.gosuslugi.ru/':'https://tochno.st/datasets/gisgkh';
const official=process.argv[2]==='official';
const report={source,checkedAt:new Date().toISOString(),status:'blocked',steps:[]};
let browser;
try{
 browser=await chromium.launch({headless:true});
 const context=await browser.newContext({acceptDownloads:true});
 const page=await context.newPage();
 const response=await page.goto(source,{waitUntil:'domcontentloaded',timeout:45000});
 report.http=response?.status();
 if(!response?.ok())throw Error('Public portal unavailable');
 let button;
 if(official){
  const registry=page.getByText('Реестр объектов жилищного фонда',{exact:true}).first();
  if(!await registry.isVisible()){
   const menu=page.getByText('Реестры',{exact:true}).first();
   await menu.waitFor({timeout:15000});
   await menu.hover();
   if(!await registry.isVisible())await menu.click({timeout:5000});
  }
  await registry.click({timeout:15000});
  report.steps.push('housing registry opened');
  button=page.getByText('Скачать',{exact:true}).first();
 }else{
  // Regional XLSX is a second published format, distinct from the earlier CSV probe.
  button=page.getByText('Скачать датасет (XLSX)',{exact:true}).first();
 }
 await button.waitFor({timeout:15000});
 const pending=page.waitForEvent('download',{timeout:30000}).catch(()=>null);
 await button.click({timeout:15000});
 const download=await pending;
 if(!download){
  // Record only control labels, never page data or entered credentials.
  const dialogs=page.getByRole('dialog');
  const dialog=await dialogs.count()?dialogs.first():null;
  report.dialogVisible=!!dialog&&await dialog.isVisible();
  report.formFieldCount=await page.locator('input[type=email]:visible,input[type=password]:visible,input[type=tel]:visible').count();
  throw Error('Published download action did not produce a file; no forms or challenges submitted');
 }
 report.filename=download.suggestedFilename();
 await mkdir('staging',{recursive:true});
 let timer;
 try{
  await Promise.race([download.saveAs('staging/housing-download'),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Public download exceeded 150 seconds')),150000)})]);
 }catch(e){await download.cancel();throw e}finally{clearTimeout(timer)}
 report.bytes=(await stat('staging/housing-download')).size;
 if(report.bytes>1024*1024*1024){await unlink('staging/housing-download');throw Error('File exceeds 1 GiB inspection budget')}
 report.status='downloaded';
}catch(e){report.message=e.message;process.exitCode=1}
finally{console.log(JSON.stringify(report));await writeFile('housing-acquisition.json',JSON.stringify(report,null,2));await browser?.close()}
