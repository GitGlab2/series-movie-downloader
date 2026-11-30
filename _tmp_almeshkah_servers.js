const {execFileSync}=require('child_process');
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const vids=[
  ['01','00d57f8d0'],['02','0bb197c35'],['03','2c75b607c'],['04','3366ef37e'],['05','89d6763e5'],
  ['06','0209f7b7f'],['07','1d8c11996'],['08','366f17d34'],['09','351f7a253'],['10','f3d58b838']
];
for(const [ep,v] of vids){
  try{
    const h=execFileSync('curl.exe',['-f','-s','-S','-L','-A',UA,'https://z1.almeshkah.net/play.php?vid='+v],{encoding:'utf8',maxBuffer:10*1024*1024});
    const servers={};
    const re=/id="server_([^"]+)"[^>]*data-embed="([^"]+)"/g;
    let m;
    while((m=re.exec(h))!==null){
      const src=(m[2].match(/src='([^']+)'/)||[])[1]||'';
      servers[m[1]]=src;
    }
    console.log(JSON.stringify({ep,v,servers}));
  }catch(e){
    console.log(JSON.stringify({ep,v,error:e.message}));
  }
}
