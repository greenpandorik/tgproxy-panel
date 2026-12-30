/** Test the assembled static demo in a fresh, isolated headless Chrome session. */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import {resolve, join, extname, sep} from "node:path";
const root=resolve(process.argv[2]||"_site");
const chrome=process.env.CHROME_BIN || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome","/usr/bin/google-chrome","/usr/bin/chromium","/usr/bin/chromium-browser"].find(existsSync);
assert(chrome,"Set CHROME_BIN to an installed Chromium/Chrome binary");
assert(existsSync(join(root,"demo/index.html")),"Build the site first");
const types={".html":"text/html; charset=utf-8",".css":"text/css",".js":"application/javascript",".png":"image/png",".jpg":"image/jpeg",".svg":"image/svg+xml",".woff2":"font/woff2",".mp4":"video/mp4",".json":"application/json"};
const server=createServer((req,res)=>{
  try{
    const rel=decodeURIComponent(new URL(req.url,"http://127.0.0.1").pathname).replace(/^\/+/, "");
    let file=resolve(root,rel);if(file!==root&&!file.startsWith(root+sep)){res.writeHead(403);res.end();return}
    if(statSync(file).isDirectory())file=join(file,"index.html");
    res.setHeader("Content-Type",types[extname(file)]||"application/octet-stream");res.end(readFileSync(file))
  }catch{res.writeHead(404);res.end()}
});
await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
const origin="http://127.0.0.1:"+server.address().port;
const profile=mkdtempSync(join(tmpdir(),"tgproxy-site-test-"));
const proc=spawn(chrome,["--headless=new","--no-first-run","--disable-background-networking","--disable-component-update","--disable-dev-shm-usage","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
const wait=ms=>new Promise(r=>setTimeout(r,ms));let socket;
try{
  let port;for(let i=0;i<100;i++){try{port=readFileSync(join(profile,"DevToolsActivePort"),"utf8").split("\n")[0];break}catch{await wait(100)}}assert(port,"Chrome startup timeout");
  const list=await(await fetch("http://127.0.0.1:"+port+"/json/list")).json();
  socket=new WebSocket(list.find(x=>x.type==="page").webSocketDebuggerUrl);
  await new Promise((ok,bad)=>{socket.addEventListener("open",ok,{once:true});socket.addEventListener("error",bad,{once:true})});
  let seq=0,pending=new Map();socket.addEventListener("message",e=>{let m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){let [ok,bad]=pending.get(m.id);pending.delete(m.id);m.error?bad(Error(m.error.message)):ok(m.result)}});
  const send=(method,params={})=>new Promise((ok,bad)=>{let id=++seq;pending.set(id,[ok,bad]);socket.send(JSON.stringify({id,method,params}))});
  const evaluate=async expression=>{let r=await send("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value};
  async function until(fn){for(let i=0;i<60;i++){if(await evaluate(fn))return;await wait(100)}throw Error("Timed out: "+fn)}
  await send("Page.enable");await send("Network.enable");
  // These tests need only the local static files; no analytics or third-party access.
  await send("Network.setBlockedURLs",{urls:["https://*"]});
  for(const [lang,prefix] of [["ru","/"],["en","/en/"]]){
    for(const [width,height] of [[1440,1000],[390,844],[320,740]]){
      await send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:width<650});
      await send("Page.navigate",{url:origin+prefix});
      await until("document.readyState==='complete'&&!!document.querySelector('.tour-video')");
      await evaluate("document.fonts.ready.then(()=>true)");
      const landing=await evaluate("({width:innerWidth,scroll:document.documentElement.scrollWidth,lang:document.documentElement.lang,video:document.querySelector('.tour-video').preload,link:document.querySelector('.demo-cta').getAttribute('href')})");
      assert.equal(landing.lang,lang);assert.equal(landing.video,"none");assert.equal(landing.link,"demo/");assert.equal(landing.width,width);assert(landing.scroll<=width+1,lang+" landing overflow at "+width);
      if(width===1440){
        const video=await evaluate("(async()=>{const v=document.querySelector('.tour-video');const meta=new Promise((ok,bad)=>{v.addEventListener('loadedmetadata',ok,{once:true});v.addEventListener('error',()=>bad(Error('Video could not decode')),{once:true});setTimeout(()=>bad(Error('Video metadata timeout')),8000)});v.load();await meta;return {duration:v.duration,width:v.videoWidth,height:v.videoHeight}})()");
        assert(video.duration>15&&video.duration<20&&video.width===1280&&video.height===720,JSON.stringify(video));
        console.log("PASS",lang,"video metadata",video.duration.toFixed(2)+"s");
      }
      if(process.env.DEMO_SCREENSHOTS){
        await evaluate("document.documentElement.style.scrollBehavior='auto';document.getElementById('demo-tour').scrollIntoView({block:'start',behavior:'instant'})");
        const snap=await send("Page.captureScreenshot",{format:"png"});
        const {mkdirSync,writeFileSync}=await import("node:fs");mkdirSync(process.env.DEMO_SCREENSHOTS,{recursive:true});writeFileSync(join(process.env.DEMO_SCREENSHOTS,lang+"-landing-"+width+".png"),Buffer.from(snap.data,"base64"));
      }
      await evaluate("document.querySelector('.demo-cta').click()");
      await until("location.pathname.endsWith('/demo/')&&document.readyState==='complete'&&document.querySelector('#curve').getAttribute('points')?.length>20");
      await evaluate("document.fonts.ready.then(()=>true)");
      const r=await evaluate("(()=>{const q=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];const ok=[];q('[data-range=\"6\"]').click();ok.push(q('[data-range=\"6\"]').getAttribute('aria-pressed')==='true'&&q('#rangeNum').textContent.includes('147'));q('[data-filter=waiting]').click();ok.push(all('[data-server]:not([hidden])').length===1);q('[data-tab=activity]').click();q('[data-act=error]').click();ok.push(all('[data-event]:not([hidden])').length===1&&q('#activityCount').textContent.startsWith('1'));q('[data-tab=backups]').click();ok.push(q('#backups').hidden===false&&q('#activity').hidden);q('[data-tab=backups]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));ok.push(!q('#updates').hidden&&document.activeElement===q('[data-tab=updates]'));q('#tourStart').click();q('#tourNext').click();ok.push(!q('#activity').hidden);q('#tourReset').click();ok.push(!q('#overview').hidden&&all('[data-server]:not([hidden])').length===4&&q('[data-range=\"24\"]').getAttribute('aria-pressed')==='true');return {ok,width:innerWidth,scroll:document.documentElement.scrollWidth,lang:document.documentElement.lang,desc:q('#rangeDesc').textContent}})()");
      assert.equal(r.lang,lang);assert.equal(r.width,width);assert(r.scroll<=width+1,lang+" demo overflow "+width);assert(r.ok.every(Boolean),JSON.stringify(r));assert(lang==="ru"?r.desc.includes("24 часа"):r.desc.includes("24 hours"));
      console.log("PASS",lang,width+"×"+height,"landing, demo tabs, keyboard, filters, reset");
      if(process.env.DEMO_SCREENSHOTS){await evaluate("document.documentElement.style.scrollBehavior='auto';window.scrollTo(0,0)");const snap=await send("Page.captureScreenshot",{format:"png"});const {mkdirSync,writeFileSync}=await import("node:fs");mkdirSync(process.env.DEMO_SCREENSHOTS,{recursive:true});writeFileSync(join(process.env.DEMO_SCREENSHOTS,lang+"-"+width+".png"),Buffer.from(snap.data,"base64"))}
    }
  }
}finally{socket?.close();proc.kill();server.close();await wait(300);rmSync(profile,{recursive:true,force:true})}
