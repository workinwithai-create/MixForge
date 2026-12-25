// CHROMIUM=/path/to/chromium node tests/warehouse-browser.mjs
// Playwright with only local source. Fake parent, WAV test impulses and entitlement responses.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror',error => errors.push(error.message));
  const host = 'https://pipe-dreams-warehouse-git-pds-link-release-forge.vercel.app';
  const origin = 'https://mix-forge-git-pds-link-release-forge.vercel.app';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin===host) return route.fulfill({contentType:'text/html',body:
      '<script>window.msg=[];onmessage=e=>msg.push(e.data)</script><iframe src="'+origin+'/?pipe-dreams=1"></iframe>'});
    if (url.origin===origin && url.pathname==='/api/entitlement') {
      const entitled = route.request().headers().authorization === 'Bearer fixture';
      return route.fulfill({json:{entitled,userId:'test',product:entitled?'mix':null}});
    }
    if (url.origin===origin && (url.pathname==='/' || /^\/js\/[a-z0-9-]+\.js$/.test(url.pathname))) {
      const path = url.pathname==='/' ? '/index.html' : url.pathname;
      return route.fulfill({contentType:path.endsWith('.js')?'application/javascript':'text/html',
        body:readFileSync(new URL('..'+path, import.meta.url))});
    }
    return route.abort();
  });
  await page.goto(host);
  await page.waitForFunction(()=>msg.some(m=>m.type==='PIPE_DREAMS_ROOM_READY'));
  const frame = page.frames()[1];
  const send = value => page.evaluate(([data,origin])=>frames[0].postMessage(data,origin),[value,origin]);
  const wait = type => page.waitForFunction(type=>msg.some(m=>m.type===type),type);
  const inputs = ['Vocals','Bass'].map((name,i)=>({assetId:name,name,gain:1,pan:i?1:-1,asset:{assetId:name,songId:'A'}}));
  const payload = {songId:'A',revisionId:'r',bindingId:'b',title:'Studio test',sourceRoom:'HIGH-DEA',
    targetRoom:'MIXFORGE',contract:'pipe-dreams-song-v1',mix:{inputs}};
  await send({type:'PDS_MIX_BIND',token:'t'});
  await send({type:'PIPE_DREAMS_SONG_HANDOFF',payload});
  for (let i=0;i<2;i++) {
    await page.waitForFunction(i=>msg.filter(m=>m.type==='PIPE_DREAMS_ASSET_REQUEST').length>i,i);
    await page.evaluate(([origin,i])=>{
      const request = msg.filter(m=>m.type==='PIPE_DREAMS_ASSET_REQUEST')[i];
      const bytes=new ArrayBuffer(44+48000*2),v=new DataView(bytes);
      for(const [offset,label] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) for(let j=0;j<label.length;j++) v.setUint8(offset+j,label.charCodeAt(j));
      for(const [k,n] of [[4,bytes.byteLength-8],[16,16],[24,48000],[28,96000],[40,96000]]) v.setUint32(k,n,true);
      for(const [k,n] of [[20,1],[22,1],[32,2],[34,16],[44+2*4800,8000/(i+1)]]) v.setUint16(k,n,true);
      const reply = {...request,type:'PIPE_DREAMS_ASSET_RESPONSE',ok:true,bytes,mimeType:'audio/wav'};
      frames[0].postMessage({...reply,ok:false,songId:'wrong'},origin);
      frames[0].postMessage(reply,origin,[bytes]);
    },[origin,i]);
  }
  await wait('PIPE_DREAMS_MIXFORGE_LOADED');
  assert.equal(await frame.locator('#rebuildRows .rebuild-row').count(),2);
  await frame.evaluate(()=>$('rebuildUseBtn').click());
  await frame.waitForFunction(()=>state.original && state.libraryRebuild);
  assert.deepEqual(await frame.evaluate(()=>[state.original.sampleRate,state.original.length]),[48000,48000]);
  const peaks=await frame.evaluate(()=>[0,1].map(c=>{
    const samples=state.original.getChannelData(c);
    let k=0;
    for(let i=1;i<samples.length;i++) if(Math.abs(samples[i])>Math.abs(samples[k]))k=i;
    return [k/state.original.sampleRate,samples[k]];
  }));
  assert.ok(Math.abs(peaks[0][0]-.1)<.0001 && peaks[0][0]===peaks[1][0]);
  assert.ok(Math.abs(peaks[0][1]/peaks[1][1]-2)<.01);
  await page.waitForFunction(()=>msg.some(m=>m.kind==='original'));
  assert.deepEqual(await page.evaluate(()=>msg.filter(m=>m.type==='PDS_MIX_HISTORY'&&m.token==='t').map(m=>m.kind)),['stem','stem','original']);
  // Real Quick Master render of the fixture mix. Sign-in responses are synthetic.
  const click = () => frame.evaluate(async()=>{await $('studioMasterBtn').onclick(); return $('exportStatus').textContent;});
  const rendered = await frame.evaluate(async()=>{
    state.mixMetrics=measureBuffer(state.original);
    await mfStartQuickMaster();
    return {label:$('masterStatus').textContent, hasAudio:!!state.master && state.master !== state.original,
      valid: Number.isFinite(state.finalMetrics?.peakDb)};
  });
  assert.ok(rendered.hasAudio && rendered.valid, JSON.stringify(rendered));
  assert.match(await click(),/access/);
  await send({type:'PIPE_DREAMS_STUDIO_SESSION',accessToken:'fixture'});
  await wait('PIPE_DREAMS_STUDIO_SESSION_READY');
  await frame.evaluate(()=>{state.masterDirty=true;});
  assert.match(await click(),/out of date/);
  await frame.evaluate(()=>{state.masterDirty=false;});
  assert.match(await click(),/Sent to Studio/);
  await wait('PIPE_DREAMS_MIXFORGE_RELEASE_READY');
  const metadata=await page.evaluate(async()=>{
    const master=msg.find(m=>m.type==='PIPE_DREAMS_MIXFORGE_RELEASE_READY');
    const header=new DataView(await master.blob.arrayBuffer());
    return {songId:master.songId,inputIds:master.inputIds,bits:header.getUint16(34,true),id:master.asset.assetId};
  });
  assert.deepEqual(metadata.inputIds,['Vocals','Bass']);
  assert.equal(metadata.bits,24);
  assert.equal(metadata.songId,'A');
  await send({type:'PIPE_DREAMS_ASSET_REQUEST',songId:'A',assetId:metadata.id,requestId:'read'});
  await wait('PIPE_DREAMS_ASSET_RESPONSE');
  assert.ok(await page.evaluate(async()=>{
    const a=new Uint8Array(msg.find(m=>m.type==='PIPE_DREAMS_ASSET_RESPONSE').bytes);
    const b=new Uint8Array(await msg.find(m=>m.type==='PIPE_DREAMS_MIXFORGE_RELEASE_READY').blob.arrayBuffer());
    return a.length===b.length && a.every((v,i)=>v===b[i]);
  }));
  await send({type:'PDS_MIX_BIND',token:'new-song'});
  await frame.waitForFunction(()=>$('studioMasterBtn').hidden);
  assert.match(await click(),/changed/);
  const other = { ...payload, songId:'B', bindingId:'b2', mix:{inputs:[{assetId:'solo',name:'Solo'}]} };
  await send({type:'PIPE_DREAMS_SONG_HANDOFF',payload:other});
  await frame.getByRole('button',{name:'Replace desk with Studio inputs'}).click();
  await page.waitForFunction(()=>msg.some(m=>m.type==='PIPE_DREAMS_ASSET_REQUEST'&&m.songId==='B'));
  await page.evaluate(origin=>{
    const input=msg.find(m=>m.type==='PIPE_DREAMS_ASSET_REQUEST'&&m.songId==='B');
    const bytes=msg.find(m=>m.type==='PIPE_DREAMS_ASSET_RESPONSE').bytes;
    frames[0].postMessage({...input,type:'PIPE_DREAMS_ASSET_RESPONSE',ok:true,bytes},origin);
  },origin);
  await page.waitForFunction(()=>msg.some(m=>m.type==='PIPE_DREAMS_MIXFORGE_LOADED'&&m.songId==='B'));
  assert.ok(await frame.evaluate(()=>state.file.name==='Solo.wav'&&!state.master&&!$('rebuildPanel')));
  assert.deepEqual(errors,[]);
  console.log('Warehouse browser passed. Two inputs, aligned impulses, local history, entitlement, dirty render, 24-bit WAV, byte recovery, song switch.',peaks);
} finally { await browser.close(); }
