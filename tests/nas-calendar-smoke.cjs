const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:'),fs=require('fs'),assert=require('node:assert/strict');
const routes=[],m={},deps={'./db':{db},'./permissions':{can:u=>u.allow},'./payments':{onLinkChange(){},isConnected:()=>true},'./audit':{logAudit(){}}};
new Function('require','module',fs.readFileSync('booking.js','utf8'))(n=>deps[n]|| (n==='crypto'?require(n):{}),m);
const {register,quote}=m.exports;
register({route:(verb,re,fn)=>routes.push({verb,re,fn}),authenticate:r=>({user:{id:1,allow:r.allow}}),readBody:r=>r.body,sendJSON:(res,status,obj)=>Object.assign(res,{status,obj})});
async function call(path,body,allow=true){
 const url='/api/booking/admin'+path,res={};
 await routes.find(r=>r.verb===(body?'POST':'GET')&&r.re.test(url.split('?')[0])).fn({url,body,allow},res);
 return res;
}
(async()=>{
 db.exec("UPDATE bk_room_types SET units=3,base_rate=38000");
 const t=db.prepare("SELECT * FROM bk_room_types WHERE code='single'").get();
 const d=(await call('')).obj.days,fromDate=d[1].date,toDate=d[2].date;
 const q=()=>quote(t,{checkIn:fromDate,checkOut:d[3].date,adults:1},Date.now());
 assert.equal(q().total,76000);
 const set=(limit,allow=true)=>call('/night-limits',{roomType:'single',fromDate,toDate,limit},allow);
 assert.equal((await set(0,false)).status,403);assert.equal((await set(4)).status,400);
 assert.equal((await set(0)).status,200);assert.equal(q().reason,'sold_out');
 await set(null);assert.equal(q().total,76000);
 for(const status of ['PENDING','CONFIRMED'])db.prepare("INSERT INTO bk_bookings(ref,room_type,check_in,check_out,nights,adults,first_name,last_name,nightly,subtotal,total,status,hold_until,created_at) VALUES(?,'single',?,?,1,1,'test','test','[]',38000,38000,?,?,1)").run(status,toDate,d[3].date,status,Date.now()+50000);
 assert.equal((await set(1)).status,409);assert.equal(q().available,true);
 assert.equal((await set(2)).status,200);assert.equal(q().reason,'sold_out');
 await set(null);assert.equal(q().total,76000);
 const D=(await call('?start='+fromDate)).obj;
 assert.equal(D.days[0].date,fromDate);assert.equal(D.days[1].rooms.find(r=>r.type==='single').left,1);
 const src=fs.readFileSync('bk-admin.js','utf8').split('if(!TOKEN) lock')[0];
 const html=new Function('window','localStorage','D',src+'; S.data=D;return vCalendar()')({}, {getItem(){}},D);
 assert.equal((html.match(/<td /g)||[]).length,60); assert(html.includes('King Room'));assert(html.includes('Bulk edit'));
 assert.equal(db.prepare('SELECT sum(total) n FROM bk_bookings').get().n,76000);
 console.log('PASS');
})()
