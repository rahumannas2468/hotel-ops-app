const assert=require('node:assert/strict'),db=new(require('node:sqlite').DatabaseSync)(':memory:'),routes=[];
require('./lobby').register({db,route:(m,re,h)=>routes.push(h),authenticate:r=>r.admin,requireAdmin:(a,res)=>a||!!res.writeHead(403),sendJSON:(res,s,o)=>{res.s=s;res.o=o},readBody:r=>r.b});
async function call(b,key=null,admin=true){
const res={writeHead(s){this.s=s},end(t){this.o=JSON.parse(t)}};
await routes[key===null?0:1]({b,admin,headers:{authorization:'Bearer '+key}},res);return res}
(async()=>{
const status={lists:[[],[],[]],times:[],slots:[]};
assert.equal((await call({action:'pair'},null,false)).s,403);
const {pin}=(await call({action:'pair'})).o;
assert.equal((await call({pin:'bad'},'')).s,401);
const {key}=(await call({pin},'')).o;assert.ok(key);
assert.equal((await call({pin},'')).s,401);
await call({status},key);
assert.equal((await call({action:'status'})).o.online,true);
for(const action of ['play','pause','slots','volume','delete','times'])assert.equal((await call({action})).s,200);
const queue=(await call({status},key)).o.queue;assert.equal(queue.length,6);
assert.equal((await call({status,ack:queue.at(-1).n},key)).o.queue.length,0);
const id=require('crypto').randomUUID();
for(let i=0;i<2;i++)assert.equal((await call({action:'upload',name:'test.mp3',total:2,id,p:0,i,data:'YQ=='})).s,200);
assert.equal((await call({status},key)).o.upload.id,id);
assert.equal((await call({part:id,i:1},key)).o.data,'YQ==');
assert.equal((await call({status,done:id},key)).o.upload,null);
await call({action:'unlink'});assert.equal((await call({status},key)).s,401);
console.log('PASS')
})()
