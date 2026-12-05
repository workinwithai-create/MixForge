import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const context = vm.createContext({console, setTimeout, clearTimeout});
vm.runInContext(fs.readFileSync(new URL('../js/app-timeline-analysis.js', import.meta.url), 'utf8'), context);
// Load only the pure plan functions and candidate adapter; the browser file
// also installs UI hooks that are not part of this headless test.
const source = fs.readFileSync(new URL('../js/app-targeted-repair.js', import.meta.url), 'utf8');
vm.runInContext(source.slice(0, source.indexOf('function mfTargetEnvelope')) +
  source.slice(source.indexOf('async function mfAnalyzeSeparatedTrackRegions')), context);
const sr=24000, duration=8;
function make(fn) {
  const data=Float32Array.from({length:sr*duration},(_,i)=>fn(i/sr));
  return {length:data.length, duration, sampleRate:sr, numberOfChannels:1, getChannelData:()=>data};
}
context.inputs={
  bass: make(t=>.35*Math.sin(2*Math.PI*40*t)),
  guitar: make(t=>t>=2&&t<5?.32*(Math.sin(2*Math.PI*320*t)+0.5*Math.sin(2*Math.PI*2800*t)):0.02*Math.sin(2*Math.PI*320*t)),
  'lead-vocal':make(t=>t>=3&&t<4.5?Math.sign(Math.sin(2*Math.PI*440*t)):t>=2&&t<5?.14*Math.sin(2*Math.PI*440*t):.05*Math.sin(2*Math.PI*440*t)),
};
const findings=await vm.runInContext('mfAnalyzeSeparatedTrackRegions(inputs)',context);
assert.ok(findings.some(x=>x.stem==='lead-vocal'&&x.type==='clipping'&&x.start<4.5&&x.end>3&&x.safety==='blocked'));
assert.ok(findings.filter(x=>x.stem==='bass'&&x.type==='sub_bass_heavy').every(x=>x.safety==='review'));
assert.ok(findings.some(x=>x.stem==='guitar'&&(x.type==='vocal_masking'||x.type==='low_mid_congestion')&&x.start<5&&x.end>1.5));
assert.ok(findings.every(x=>!x.defaultSelected&&x.requiresAudition));
console.log('Source-local timeline candidate passed synthetic clipping, cross-stem masking and approval checks');
