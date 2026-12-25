import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import {
  finishFirstFixtureCue, injectAlignedFixtureAudio, playFixtureAudioOnce, readFixturePlaybackState,
  resetFixtureAudioToStart, disposeFixtureAudio, waitForFixtureAudioEnd, getFixtureGetUserMediaCalls,
} from './fixtureAudioStream.ts';

// Tests the harness state machine only, without claiming browser/audio/model qualification.
async function harness(t, playback = 'controlled-once', zeroPreroll = false) {
  const dir = await mkdtemp(join(tmpdir(), 'ss-fixture-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture.wav');
  await writeFile(path, new Uint8Array([0]));
  const sources = [];
  const witnesses = [];
  let resumeBarrier = null;
  let fetches = 0;
  let decodeBarrier = null;
  const tracks = [];
  class AudioContext {
    state = 'running';
    currentTime = 1;
    sampleRate = 16000;
    createBuffer(_channels, length) { const pcm = new Float32Array(length); return { getChannelData: () => pcm }; }
    createConstantSource() {
      const witness = { offset: { value: 1 }, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
      witnesses.push(witness); return witness;
    }
    async resume() { if (resumeBarrier) await resumeBarrier; this.state = 'running'; }
    async close() { this.state = 'closed'; }
    async decodeAudioData() { if (decodeBarrier) await decodeBarrier; return { duration: 2 }; }
    createMediaStreamDestination() {
      const track = { readyState: 'live', stop() { this.readyState = 'ended'; } };
      tracks.push(track);
      return { stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
    }
    createBufferSource() {
      const source = { loop: false, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
      sources.push(source);
      return source;
    }
  }
  const state = new Map();
  const browser = {
    sessionStorage: { getItem: (k) => state.get(k) ?? null, setItem: (k,v) => state.set(k,v) },
    AudioContext, navigator: { mediaDevices: { getUserMedia: async () => null } },
    // Nightly 51690450753: the fixture never travels over the network (a route turned the HTTP cache off); counted to prove it.
    fetch: async () => { fetches += 1; throw new Error('the fixture path must not fetch'); },
    performance: { now: () => 100 }, console: { log() {} },
  };
  browser.window = browser;
  const context = createContext(browser);
  const routes = [];
  const page = {
    route: async (glob) => { routes.push(glob); },
    addInitScript: async (fn, arg) => runInContext(`(${fn.toString()})(${JSON.stringify(arg)})`, context),
    evaluate: async (fn) => runInContext(`(${fn.toString()})()`, context),
  };
  await injectAlignedFixtureAudio(page, path, { playback, zeroPreroll });
  return { page, sources, witnesses, tracks, capture: () => browser.navigator.mediaDevices.getUserMedia({ audio: true }),
    network: () => ({ fetches, routes: [...routes] }),
    setDecodeBarrier: (value) => { decodeBarrier = value; },
    setResumeBarrier: (value) => { resumeBarrier = value; } };
}

test('controlled fixture stays silent until capture, plays once, requires rearm, and disposes', async (t) => {
  const h = await harness(t);
  await assert.rejects(playFixtureAudioOnce(h.page), /requires one live capture/);
  await h.capture();
  assert.equal(h.sources.length, 0);
  assert.equal((await readFixturePlaybackState(h.page)).phase, 'ready');
  await playFixtureAudioOnce(h.page);
  assert.equal(h.sources.length, 1);
  assert.equal(h.sources[0].loop, false);
  await assert.rejects(playFixtureAudioOnce(h.page), /armed ready take/);
  h.sources[0].onended();
  assert.equal((await readFixturePlaybackState(h.page)).phase, 'ended');
  assert.equal((await waitForFixtureAudioEnd(h.page)).phase, 'ended');
  await assert.rejects(playFixtureAudioOnce(h.page), /armed ready take/);
  await resetFixtureAudioToStart(h.page);
  await playFixtureAudioOnce(h.page);
  assert.equal(h.sources.length, 2);
  await disposeFixtureAudio(h.page);
  assert.equal((await readFixturePlaybackState(h.page)).activeStreams, 0);
  assert.equal((await readFixturePlaybackState(h.page)).phase, 'disposed');
});

// The fixture bytes are decoded in the page, so the decode is the one asynchronous boundary left before acquisition.
for (const stage of ['Decode']) {
  for (const action of ['dispose', 'reset']) {
    test(`${action} during pending ${stage} refuses obsolete microphone acquisition`, async (t) => {
      const h = await harness(t);
      let release;
      h[`set${stage}Barrier`](new Promise((resolve) => { release = resolve; }));
      const pending = h.capture();
      // Allow fetch/arrayBuffer/decode to reach the selected asynchronous boundary.
      await new Promise((resolve) => setImmediate(resolve));
      if (action === 'dispose') await disposeFixtureAudio(h.page);
      else await resetFixtureAudioToStart(h.page);
      release();
      await assert.rejects(pending, /capture changed during microphone acquisition/);
      const state = await readFixturePlaybackState(h.page);
      assert.equal(state.phase, action === 'dispose' ? 'disposed' : 'waiting-for-capture');
      assert.equal(state.activeStreams, 0);
      assert.equal(h.tracks.length, 0);
      assert.equal(h.sources.length, 0);
      if (action === 'reset') {
        await h.capture();
        assert.equal((await readFixturePlaybackState(h.page)).phase, 'ready');
      }
    });
  }
}

test('reset during AudioContext resume cancels pending playback', async (t) => {
  const h = await harness(t);
  await h.capture();
  let release;
  h.setResumeBarrier(new Promise((resolve) => { release = resolve; }));
  const pending = playFixtureAudioOnce(h.page);
  await resetFixtureAudioToStart(h.page);
  release();
  await assert.rejects(pending, /capture changed/);
  assert.equal(h.sources.length, 0);
});

test('legacy default behavior still begins a looping source at microphone acquisition', async (t) => {
  const h = await harness(t, 'legacy-loop');
  await h.capture();
  assert.equal(h.sources.length, 1);
  assert.equal(h.sources[0].loop, true);
  await resetFixtureAudioToStart(h.page);
  assert.equal(h.sources.length, 2);
});

// PR1762 legacy real-consumer controls retained verbatim alongside model controls.
function fakePage({media=true,audio=true,webkit=false}={}) {
  const sources=[],destinations=[],fulfilled=[],routes=[],fetches=[],passthrough=[];
  const decoded={fixture:true},decodedBytes=[];
  let decodes=0,resumes=0;
  class AudioContext {
    state='suspended';
    async resume(){resumes++;this.state='running';}
    async decodeAudioData(bytes){decodes++;decodedBytes.push(Buffer.from(bytes));return decoded;}
    createMediaStreamDestination(){const dest={stream:{id:destinations.length}};destinations.push(dest);return dest;}
    createBufferSource(){
      const source={starts:[],stopped:false,connect(dest){this.dest=dest;},start(at){this.starts.push(at);},stop(){this.stopped=true;}};
      sources.push(source);return source;
    }
  }
  const original=async constraints=>{passthrough.push(constraints);return 'real-mic-sentinel';};
  const window=audio?{[webkit?'webkitAudioContext':'AudioContext']:AudioContext}:{};
  const navigator=media?{mediaDevices:{getUserMedia:original}}:{};
  const context=vm.createContext({window,navigator,console:{log(){}},fetch:async(url,options)=>{
    fetches.push({url,options});return {arrayBuffer:async()=>new ArrayBuffer(4)};
  }});
  const evaluate=(fn,arg)=>vm.runInContext(`(${fn.toString()})`,context)(arg);
  const page={route:async(glob,handler)=>{
    routes.push(glob);await handler({fulfill:async value=>fulfilled.push(value)});
  },addInitScript:async(fn,arg)=>evaluate(fn,arg),evaluate:async fn=>evaluate(fn)};
  return {page,window,navigator,sources,destinations,fulfilled,routes,fetches,passthrough,original,decodedBytes,
    counts:()=>({decodes,resumes})};
}

test('real helper injects exact fixture bytes and resets reused and reacquired streams to zero',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fixture-audio-consumer-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const fixture=path.join(dir,'fixture.wav'),bytes=Buffer.from('offline fixture bytes');
  await fs.writeFile(fixture,bytes);
  const f=fakePage();
  await injectAlignedFixtureAudio(f.page,fixture);
  // Nightly 51690450753: no route (it turned the HTTP cache off); the exact bytes reach the decoder through the init script.
  assert.deepEqual(f.routes,[]);
  assert.deepEqual(f.fulfilled,[]);
  assert.equal(await getFixtureGetUserMediaCalls(f.page),0);
  const gum=f.navigator.mediaDevices.getUserMedia;
  assert.equal(await gum({video:true}),'real-mic-sentinel');
  assert.equal(f.passthrough.length,1);
  const stream=await gum({audio:true});
  assert.equal(stream,f.destinations[0].stream);
  assert.equal(await getFixtureGetUserMediaCalls(f.page),1);
  assert.deepEqual(f.sources[0].starts,[0]);
  assert.equal(f.sources[0].loop,true);
  assert.equal(f.sources[0].dest,f.destinations[0]);
  await resetFixtureAudioToStart(f.page);
  assert.equal(f.sources[0].stopped,true);
  assert.equal(f.sources[1].dest.stream,stream);
  assert.deepEqual(f.sources[1].starts,[0]);
  const second=await gum({audio:true});
  assert.notEqual(second,stream);
  assert.equal(await getFixtureGetUserMediaCalls(f.page),2);
  await resetFixtureAudioToStart(f.page);
  assert.equal(f.sources.length,5);
  assert.equal(f.sources[1].stopped,true);
  assert.equal(f.sources[2].stopped,true);
  assert.equal(f.sources[3].dest.stream,stream);
  assert.equal(f.sources[4].dest.stream,second);
  assert.ok(f.sources.every(source=>source.starts.length===1&&source.starts[0]===0));
  assert.deepEqual(f.counts(),{decodes:1,resumes:1});
  assert.equal(f.fetches.length,0);
  assert.deepEqual(f.decodedBytes,[bytes]);
});

test('nightly 51690450753: exact bytes of a real fixture reach the decoder with no route and no fetch, for every byte value',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fixture-audio-bytes-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  // Synthetic only (the native evidence runs this file alone in a scratch copy); the real WAVs are checked in rwtRepeatFixtureFreshPageSwap.
  const every=path.join(dir,'every.wav'),large=path.join(dir,'large.wav');
  await fs.writeFile(every,Buffer.from(Array.from({length:259},(_,i)=>i%256)));
  await fs.writeFile(large,Buffer.from(Array.from({length:2_000_003},(_,i)=>(i*131+7)%256)));
  for(const file of [every,large]){
    const f=fakePage();
    await injectAlignedFixtureAudio(f.page,file);
    await f.navigator.mediaDevices.getUserMedia({audio:true});
    assert.deepEqual(f.routes,[]);
    assert.equal(f.fetches.length,0);
    assert.equal(f.decodedBytes.length,1);
    assert.ok(f.decodedBytes[0].equals(await fs.readFile(file)),'decoded bytes are the file\'s exact bytes');
  }
});

test('reset/count are safe before injection and unsupported environments preserve the real mic',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'fixture-audio-unsupported-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const fixture=path.join(dir,'fixture.wav');await fs.writeFile(fixture,'offline');
  for(const options of [{media:false},{audio:false}]) {
    const f=fakePage(options);
    await resetFixtureAudioToStart(f.page);
    assert.equal(await getFixtureGetUserMediaCalls(f.page),0);
    await injectAlignedFixtureAudio(f.page,fixture);
    assert.equal(f.navigator.mediaDevices?.getUserMedia,options.media===false?undefined:f.original);
    assert.equal(f.sources.length,0);
  }
  const fallback=fakePage({webkit:true});
  await injectAlignedFixtureAudio(fallback.page,fixture);
  await fallback.navigator.mediaDevices.getUserMedia({audio:true});
  assert.equal(await getFixtureGetUserMediaCalls(fallback.page),1);
  assert.deepEqual(fallback.sources[0].starts,[0]);
  const missing=fakePage();
  await assert.rejects(injectAlignedFixtureAudio(missing.page,path.join(dir,'absent.wav')),/ENOENT/);
  assert.equal(missing.routes.length,0);
});

test('cue-loop warms with bounded non-speech audio, preserves looping WAV, and rejects stale render witnesses', async (t) => {
  const h = await harness(t, 'cue-loop');
  await h.capture();
  const preroll = h.sources[0].buffer.getChannelData(0);
  assert.ok(preroll.some((sample) => sample !== 0));
  assert.ok(preroll.every((sample) => Math.abs(sample) < 0.003));
  assert.equal(h.sources.length, 1);
  const started = await playFixtureAudioOnce(h.page);
  assert.equal(started.onsetLatestMs, null);
  assert.equal(h.sources[1].loop, true);
  const olderWitness = h.witnesses[0].onended;
  olderWitness();
  assert.ok((await readFixturePlaybackState(h.page)).onsetLatestMs >= started.onsetEarliestMs);
  await resetFixtureAudioToStart(h.page);
  await playFixtureAudioOnce(h.page);
  olderWitness();
  assert.equal((await readFixturePlaybackState(h.page)).onsetLatestMs, null);
  h.witnesses[1].onended();
  assert.ok((await readFixturePlaybackState(h.page)).onsetLatestMs >= started.onsetEarliestMs);
  await disposeFixtureAudio(h.page);
});

test('cue-loop zero negative leaves the stream without a pre-cue source', async (t) => {
  const h = await harness(t, 'cue-loop', true);
  await h.capture();
  assert.equal(h.sources.length, 0);
  assert.equal((await readFixturePlaybackState(h.page)).phase, 'ready');
  await disposeFixtureAudio(h.page);
});

test('J3.a first cue warms without speech, renders one cycle and restores legacy mode only when explicitly released after save', async (t) => {
  const h = await harness(t, 'cue-once-first');
  await assert.rejects(finishFirstFixtureCue(h.page), /was not played/);
  await h.capture();
  assert.equal(h.sources.length, 1);
  assert.ok(h.sources[0].buffer.getChannelData(0).every(x => Math.abs(x) < 0.003));
  const first = await playFixtureAudioOnce(h.page);
  assert.equal(h.sources[1].loop, false);
  h.witnesses[0].onended();
  assert.ok((await readFixturePlaybackState(h.page)).onsetLatestMs >= first.onsetEarliestMs);
  await assert.rejects(playFixtureAudioOnce(h.page), /armed ready take/);
  h.sources[1].onended();
  assert.equal(h.sources.length, 2, 'no new speech source may start while the take is settling');
  await finishFirstFixtureCue(h.page);
  assert.equal(h.sources[2].loop, true);
  await h.capture();
  assert.equal(h.sources[3].loop, true);
  await assert.rejects(playFixtureAudioOnce(h.page), /not installed/);
});
