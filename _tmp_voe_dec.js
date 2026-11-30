const fs=require('fs');
const h=fs.readFileSync(process.env.TEMP+'\\voe2_ep1.html','utf8');
const i=h.indexOf('<script type="application/json">');
const j=h.indexOf('</script>',i);
const raw=h.slice(i+'<script type="application/json">'.length,j);
const arr=JSON.parse(raw);
let s=arr[0];

function rot13(str){return str.replace(/[a-zA-Z]/g,c=>String.fromCharCode((c<='Z'?90:122)>=(c=c.charCodeAt(0)+13)?c:c-26));}
function tryDec(label,fn){try{const r=fn(); if(r && (r.includes('mp4')||r.includes('m3u8')||r.includes('http'))) console.log(label,'OK',r.slice(0,300));}catch(e){} }

// pattern 1: token replace then rot13 then base64
tryDec('p1',()=>{
  let t=s.replace(/\^\^/g,'').replace(/~@/g,'').replace(/@\$/g,'').replace(/%\?/g,'').replace(/#&/g,'').replace(/\*~/g,'').replace(/!!/g,'');
  t=rot13(t); return Buffer.from(t,'base64').toString('utf8');
});
// pattern 2: common voe - replace @$, ^^, ~@, %?, *~, !!, #& with specific chars
const map={'@\$':'','\^\^':'','~@':'','%\?':'','\*~':'','!!':'','#&':''};
tryDec('p2',()=>{
  let t=s; for(const [k,v] of Object.entries({'^^':'','~@':'','@$':'','%?':'','*~':'','!!':'','#&':''})) t=t.split(k).join(v);
  t=rot13(t); t=t.replace(/_/g,'/').replace(/-/g,'+'); return Buffer.from(t,'base64').toString('utf8');
});
// pattern 3: shift
tryDec('p3',()=>{
  let t=s; for(const k of ['^^','~@','@$','%?','*~','!!','#&']) t=t.split(k).join('');
  let b=Buffer.from(t,'base64'); let r=Buffer.from(b.map(x=>x-3)); return r.toString('utf8');
});
// pattern 4: rot13 then shift then base64
tryDec('p4',()=>{
  let t=s; for(const k of ['^^','~@','@$','%?','*~','!!','#&']) t=t.split(k).join('');
  t=rot13(t); let b=Buffer.from(t,'base64'); return Buffer.from(b.map(x=>x-3)).toString('utf8');
});
// pattern 5: base64, shift, base64, rot13
tryDec('p5',()=>{
  let t=s; for(const k of ['^^','~@','@$','%?','*~','!!','#&']) t=t.split(k).join('');
  let b=Buffer.from(t,'base64'); let r=Buffer.from(b.map(x=>x-3)).toString('utf8');
  r=rot13(r); return Buffer.from(r.replace(/_/g,'/').replace(/-/g,'+'),'base64').toString('utf8');
});
// pattern 6: just base64 after token strip
tryDec('p6',()=>{
  let t=s; for(const k of ['^^','~@','@$','%?','*~','!!','#&']) t=t.split(k).join('');
  return Buffer.from(t,'base64').toString('utf8');
});
console.log('done');
