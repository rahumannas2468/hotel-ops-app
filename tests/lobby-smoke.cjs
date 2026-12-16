const assert=require('node:assert/strict'),fs=require('fs'),{DatabaseSync}=require('node:sqlite');
const src=fs.readFileSync('public/lobby.html','utf8').split('<script>')[1].split('</script>')[0];
new Function(src);
const {schedule,gate}=new Function(src.slice(src.indexOf('function schedule'),src.indexOf('let today='))+src.slice(src.indexOf('function gate'),src.indexOf('function tick'))+";const names=['Fajr','Dhuhr','Asr','Maghrib','Isha'];return {schedule,gate}")();
for(let d=0;d<365;d++){
 const date=new Date(Date.UTC(2026,11,16+d)).toISOString().slice(0,10),times=schedule(date);
 assert.equal(times.length,5);
 for(const [i,t] of times.entries()){
 assert(Number.isInteger(t)&&t>0&&t<1380&&(!i||t>times[i-1]));
 const now=new Date(date+'T00:00:00Z');now.setUTCMinutes(t);
 assert.equal(gate(now,times,20,0).left,1200);now.setUTCMinutes(now.getUTCMinutes()+20);assert.equal(gate(now,times,20,0).left,0);
 }
}
console.log('Al Khobar',schedule('2026-12-16'));
const db=new DatabaseSync(':memory:'),routes=[];
require('../lobby').register({db,route:(method,re,fn)=>routes.push({method,re,fn}),authenticate:r=>r.auth&&{user:r.auth},PERMS:{can:u=>u==='admin'},sendJSON:(r,s,o)=>Object.assign(r,{s,o}),readBody:r=>r.body});
async function call(path,body,auth='admin'){
 const res={},method=body?'POST':'GET';await routes.find(x=>x.method===method&&x.re.test('/api/lobby'+path)).fn({method,body,auth},res);return res
}
(async()=>{
 assert.equal((await call('',null,null)).s,401);assert.equal((await call('',null,'staff')).s,403);
 const cmd={action:'pause'},pc={id:'abcdefgh12345678',mode:'Playing',track:'test',volume:25,count:2};
 assert.equal((await call('/control',cmd)).s,409);
 assert.equal((await call('/sync',pc)).s,200);
 assert.equal((await call('/sync',{...pc,id:'secondpc12345678'})).s,409);
 assert.equal((await call('/control',{action:'volume',value:101})).s,400);
 await call('/control',cmd);const c=(await call('/sync',pc)).o.commands[0];assert.equal(c.action,'pause');
 assert.equal((await call('/sync',{...pc,ack:c.n})).o.commands.length,0);
 await call('/control',{action:'minutes',value:25});assert.equal((await call('')).o.minutes,25);
 console.log('PASS');
})()
