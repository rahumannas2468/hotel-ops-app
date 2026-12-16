'use strict';
// One authorized player per hotel. Only control messages and status cross the network.
function register({route,authenticate,sendJSON,readBody,db,PERMS}){
  db.exec("CREATE TABLE IF NOT EXISTS lobby_settings (id INTEGER PRIMARY KEY, minutes INTEGER NOT NULL)");
  let device=null, pending=[],seq=Date.now();
  const active=()=>device && Date.now()-device.at<30000;
  const state=()=>({online:!!active(),status:device?.status||null,seen:device?.at||null,
    minutes:db.prepare('SELECT minutes FROM lobby_settings WHERE id=1').get()?.minutes??20});
  function handler(fn){
    return async(req,res)=>{
      const a=authenticate(req);
      if(!a || !PERMS.can(a.user,'music.manage')) return sendJSON(res,a?403:401,{error:'Sign in to OPS with Lobby Music access.'});
      const b=req.method==='POST'?await readBody(req):{};
      const fail=(error,code=400)=>sendJSON(res,code,{error});
      if(!b||typeof b!=='object')return fail('Invalid request');
      return fn(b,obj=>sendJSON(res,200,obj),fail);
    };
  }
  route('GET',/^\/api\/lobby$/,handler((b,ok)=>ok(state())));
  route('POST',/^\/api\/lobby\/sync$/,handler((b,ok,fail)=>{
    if(typeof b.id!=='string'||!/^[-a-z0-9]{16,64}$/i.test(b.id))return fail('Invalid player');
    if(active()&&device.id!==b.id)return fail('Another computer is connected. Disconnect it first.',409);
    if(!device||device.id!==b.id)pending=[];
    if(b.release){device=null;pending=[];return ok({});}
    const {track,mode,volume,count}=b;
    if(typeof track!=='string'||typeof mode!=='string'||!Number.isInteger(volume)||volume<0||volume>100||!Number.isInteger(count))return fail('Invalid status');
    device={id:b.id,at:Date.now(),status:{track:track.slice(0,160),mode:mode.slice(0,80),volume,count}};
    pending=pending.filter(c=>c.at>Date.now()-30000&&c.n>Number(b.ack||0));
    ok({...state(),commands:pending});
  }));
  route('POST',/^\/api\/lobby\/control$/,handler((b,ok,fail)=>{
    if(b.action==='minutes'){
      if(!Number.isInteger(b.value)||b.value<1||b.value>60)return fail('Choose 1–60 minutes');
      db.prepare('INSERT OR REPLACE INTO lobby_settings(id,minutes) VALUES(1,?)').run(b.value);
    }else{
      if(!active())return fail('No active player',409);
      if(!['play','pause','next','prev','volume','test'].includes(b.action))return fail('Unknown action');
      if(b.action==='volume'&&(!Number.isInteger(b.value)||b.value<0||b.value>100))return fail('Invalid volume');
      if(pending.length>=20)return fail('Wait for the player',429);
      pending.push({action:b.action,value:b.action==='volume'?b.value:null,n:++seq,at:Date.now()});
    }
    ok(state());
  }));
}
module.exports={register};
