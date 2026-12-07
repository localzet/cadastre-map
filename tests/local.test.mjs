import test from 'node:test';
import assert from 'node:assert/strict';
import {server} from '../gateway/server.mjs';
test('same-origin frontend and health endpoint',async t=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const page=await fetch(base+'/');assert.equal(page.status,200);assert.match(await page.text(),/CADASTRE/);
 const js=await fetch(base+'/app.mjs');assert.equal(js.status,200);assert.match(js.headers.get('content-type'),/javascript/);
 assert.equal((await fetch(base+'/health').then(r=>r.json())).ok,true);
 assert.equal((await fetch(base+'/.env')).status,404);
 assert.equal((await fetch(base+'/api/geoportal/v1/intersects',{method:'POST',headers:{Origin:'https://example.invalid','Content-Type':'application/json'},body:'{}'})).status,403);
});
