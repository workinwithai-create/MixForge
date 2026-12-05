import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const make = (values) => ({sampleRate:10,length:values.length,numberOfChannels:1,getChannelData:()=>values});
const ctx=vm.createContext({cloneBuffer:b=>make(Float32Array.from(b.getChannelData(0)))});
vm.runInContext(fs.readFileSync(new URL('../js/app-stem-region-workspace.js',import.meta.url),'utf8'),ctx);
const mix=make(Float32Array.from({length:50},()=>.4));
const raw=make(Float32Array.from({length:50},()=>.2));
const fixed=make(Float32Array.from({length:50},()=>.1));
ctx.mix=mix;ctx.raw=raw;ctx.fixed=fixed;
const candidate=vm.runInContext('mfStemRegionMixDelta(mix,raw,fixed,{start:2,end:3})',ctx);
assert.ok(Math.abs(candidate.getChannelData(0)[25]-.3)<1e-6);
assert.equal(candidate.getChannelData(0)[0],mix.getChannelData(0)[0]);
assert.equal(candidate.getChannelData(0)[49],mix.getChannelData(0)[49]);
assert.ok(Math.abs(mix.getChannelData(0)[25]-.4)<1e-6);
ctx.fixed=make(new Float32Array(48));
assert.throws(()=>vm.runInContext('mfStemRegionMixDelta(mix,raw,fixed,{start:2,end:3})',ctx),/timing/);
const verification = await vm.runInContext(`mfVerifyRegionRepair(
  {sampleRate:10,length:50,numberOfChannels:1,getChannelData:()=>new Float32Array(50).fill(0.4)},
  {sampleRate:10,length:50,numberOfChannels:1,getChannelData:()=>new Float32Array(50).fill(0.2)},
  {stem:{sampleRate:10,length:50,numberOfChannels:1,getChannelData:()=>new Float32Array(50).fill(0.1)},
   mix:{sampleRate:10,length:50,numberOfChannels:1,getChannelData:()=>new Float32Array(50).fill(0.3)}},
  {type:'low_mid_congestion',safety:'safe'}
)`, ctx);
assert.equal(verification.verified, true);
const blocked = await vm.runInContext(`mfVerifyRegionRepair(mix, raw, {stem:raw, mix}, {type:'clipping', safety:'blocked'})`, ctx);
assert.equal(blocked.verified, false);
console.log('Stem-region preview: immutable source, bounded delta, timing guard, and verification passed');
