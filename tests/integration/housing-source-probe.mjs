// Public download via the publisher's documented UI; no account or form submission.
import {chromium} from 'playwright';
import {writeFile,stat,unlink} from 'node:fs/promises';
const source='https://tochno.st/datasets/gisgkh';
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({acceptDownloads:true});
const page=await context.newPage();
const report={source,checkedAt:new Date().toISOString(),status:'blocked'};
try{
 const response=await page.goto(source,{waitUntil:'domcontentloaded',timeout:45000});
 report.http=response?.status();
 if(!response?.ok())throw Error('Publisher page unavailable');
 const label=page.getByText('Скачать датасет (CSV)',{exact:true}).first();
 await label.waitFor({timeout:15000});
 const [download]=await Promise.all([page.waitForEvent('download',{timeout:30000}),label.click({timeout:15000})]);
 report.filename=download.suggestedFilename();
 let timer;
 try{
  await Promise.race([download.saveAs('housing-download'),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Public download exceeded 120 seconds')),120000)})]);
 }catch(e){await download.cancel();throw e}finally{clearTimeout(timer)}
 report.bytes=(await stat('housing-download')).size;
 if(report.bytes>512*1024*1024){await unlink('housing-download');throw Error('Download exceeds inspection budget')}
 report.status='downloaded';
}catch(e){report.message=e.message;process.exitCode=1}
finally{console.log(JSON.stringify(report));await writeFile('housing-schema.json',JSON.stringify(report,null,2));await browser.close()}
