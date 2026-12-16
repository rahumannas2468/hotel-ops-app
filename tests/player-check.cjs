const fs=require('fs'),assert=require('node:assert/strict');
const code=fs.readFileSync('public/lobby.html','utf8').split('<script>')[1].split('</script>')[0];
let now=Date.UTC(2026,11,16,6),data={};
class SimDate extends Date{static now(){return now}}
class Audio{paused=true;play(){this.paused=false;return Promise.resolve()}pause(){this.paused=true}}
const document={getElementById:id=>data[id]??={children:[]},querySelectorAll:()=>[],addEventListener(){}};
const run=new Function('document','Audio','window','location','indexedDB','setInterval','Date','localStorage','URL',code+`
tracks=[{file:{name:'a'}},{file:{name:'b'}}];choose(0);
return {audio,act,tick,track:()=>idx}`);
const p=run(document,Audio,{addEventListener(){}},{protocol:'file:'},{open:()=>({})},()=>{},SimDate,{getItem:()=>null,setItem(){}},{createObjectURL:()=>String(Math.random()),revokeObjectURL(){}});
p.act('play');assert(!p.audio.paused);p.act('test');assert(p.audio.paused);now+=20000;p.tick();assert(!p.audio.paused);
p.audio.onended();assert.equal(p.track(),1);p.audio.onended();assert.equal(p.track(),0);
now=Date.UTC(2026,11,16,8,36);p.tick();assert(p.audio.paused);now+=1200000;p.tick();assert(!p.audio.paused);
p.act('test');p.act('pause');now+=20000;p.tick();assert(p.audio.paused);console.log('Player simulation PASS');
