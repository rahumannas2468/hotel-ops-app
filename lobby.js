'use strict';
const crypto=require('node:crypto');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
function register({route,authenticate,requireAdmin,readBody,db,sendJSON}){
 db.exec('CREATE TABLE IF NOT EXISTS music_device(id INTEGER PRIMARY KEY, digest TEXT NOT NULL)');
 let digest=db.prepare('SELECT digest FROM music_device WHERE id=1').get()?.digest;
 let pin='',expiry=0,tries=0,seen=0,state=null,queue=[],job=null,seq=Date.now(),last='';
 const online=()=>Date.now()-seen<30000;
 let wake=null;
 function reset(key){
 wake?.(true);
 db.prepare('INSERT OR REPLACE INTO music_device VALUES(1,?)').run(key);
 digest=key;pin='';seen=0;state=null;queue=[];job=null;last='';
 }
 function handler(device){return async(req,res)=>{
 const reply=(o,s=200)=>{
 if(!device)return sendJSON(res,s,o);
 res.writeHead(s,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':'null','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(o))
 };
 const fail=(error,s=400)=>reply({error},s);
 if(!device&&!requireAdmin(authenticate(req),res))return;
 if(job&&Date.now()>job.end){job=null;last='Transfer expired'}
 if(device){
 const token=(req.headers.authorization||'').replace(/^Bearer /,'');
 const authorized=digest&&hash(token)===digest;
 if(!authorized&&(!pin||Date.now()>expiry||tries>=10))return fail('Pair again',401);
 const b=await readBody(req);
 if(b?.pin){
 if(typeof b.pin!=='string'||!pin||Date.now()>expiry||tries++>=10||b.pin!==pin)return fail('Invalid code',401);
 const key=crypto.randomBytes(32).toString('hex');reset(hash(key));return reply({key})
 }
 if(!authorized||hash(token)!==digest)return fail('Pair again',401);
 if(b?.part&&job?.id===b.part&&job.ready&&Number.isInteger(b.i)&&b.i>=0&&b.i<job.parts.length)return reply({data:job.parts[b.i]});
 if(!Array.isArray(b?.status?.lists)||b.status.lists.length!==3||!Array.isArray(b.status.times)||!Array.isArray(b.status.slots)||JSON.stringify(b.status).length>250000)return fail('Bad status');
 seen=Date.now();state=b.status;
 if(b.result)last=String(b.result).slice(0,120);
 if(job&&job.id===b.done)job=null;
 queue=queue.filter(c=>c.n>Number(b.ack||0)&&c.at>Date.now()-60000);
 if(b.wait===true&&!queue.length&&(!job?.ready||b.receiving===job.id)){
 if(wake)wake(true);
 const revoked=await new Promise(resolve=>{
 const finish=(cancel=false)=>{clearTimeout(timer);res.off('close',close);if(wake===finish)wake=null;resolve(cancel)};
 const close=()=>finish(true);
 const timer=setTimeout(finish,3000);wake=finish;res.once('close',close);
 });
 if(res.destroyed)return;
 if(revoked||hash(token)!==digest)return fail('Session changed',409);
 }
 return reply({fast:true,queue,upload:job?.ready?{id:job.id,name:job.name,p:job.p,total:job.parts.length}:null})
 }
 const b=await readBody(req);
 if(!b)return fail('Bad request');
 if(b.action==='pair'){pin=String(crypto.randomInt(10000000,100000000));expiry=Date.now()+300000;tries=0;return reply({pin})}
 if(b.action==='unlink'){reset('');return reply({})}
 if(b.action==='status')return reply({online:online(),linked:!!digest,state,last,busy:!!job,pending:queue.length});
 if(!online())return fail('Player offline',409);
 if(b.action==='upload'){
 if(!/^[a-f0-9-]{36}$/.test(b.id)||!Number.isInteger(b.total)||b.total<1||b.total>40||![0,1,2].includes(b.p)||typeof b.name!=='string'||b.name.length>240||!/[.]mp3$/i.test(b.name)||typeof b.data!=='string'||b.data.length>700000||!/^[a-zA-Z0-9+/]+=*$/.test(b.data))return fail('Invalid MP3');
 if(!job&&b.i===0)job={id:b.id,name:b.name,p:b.p,parts:[],total:b.total};
 if(!job||job.id!==b.id||job.parts.length!==b.i||job.ready)return fail('Transfer busy',409);
 job.parts.push(b.data);job.end=Date.now()+300000;job.ready=job.parts.length===job.total;if(job.ready)wake?.();return reply({})
 }
 if(!['play','pause','prev','next','volume','test','tone','minutes','times','reset','slots','delete','select','up','down','auto','mute','language'].includes(b.action)||JSON.stringify(b).length>500||queue.length>=30)return fail('Invalid or busy');
 queue.push({action:b.action,value:b.value,n:++seq,at:Date.now()});wake?.();return reply({})
 }}
 route('POST',/^\/api\/lobby\/admin$/,handler(false));
 route('POST',/^\/api\/lobby\/device$/,handler(true));
}
module.exports={register}
