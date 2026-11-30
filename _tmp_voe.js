const fs=require('fs');
const h=fs.readFileSync(process.env.TEMP+'\\voe2_ep1.html','utf8');
const i=h.indexOf('<script type="application/json">');
const j=h.indexOf('</script>',i);
const s=h.slice(i+'<script type="application/json">'.length,j);
console.log('LEN',s.length);
console.log(s.slice(0,150));
console.log('---');
console.log(s.slice(-150));
// also find other interesting scripts
const re=/sources\s*[:=]\s*(\{[^}]+\}|\[[^\]]+\])/g;
let m; while((m=re.exec(h))!==null) console.log('SRC',m[0].slice(0,200));
