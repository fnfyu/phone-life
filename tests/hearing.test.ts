import test from 'node:test';
import assert from 'node:assert/strict';
import {ContinuousHearing, type HearingOptions, type AsrWindow} from '../src/hearing.js';
const evidence={source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false};
function harness(extra:Partial<HearingOptions>={}){
 let now=1000;let seq=0;const commands:{command:string;args:any}[]=[];let payload:any={};
 const hearing=new ContinuousHearing({hostProcessing:()=>true,clock:{now:()=>now,setTimeout:()=>0,clearTimeout:()=>{}},device:{async hearing(command,args){commands.push({command,args});if(command==='hearing-start')return {...evidence,sessionId:'session',active:true,state:'listening'};return {...evidence,sessionId:'session',active:true,...(command==='hearing-poll'?payload:{})};}},...extra});
 return {hearing,commands,advance:(ms:number)=>{now+=ms;},set:(p:any)=>{payload=p;},chunks:(count=8)=>{const chunks=[];for(let i=0;i<count;i++){const start=seq++*16000;const pcm=Buffer.alloc(32000,1);chunks.push({seq,package:'example.media',uid:10001,startSample:start,endSample:start+16000,bytes:pcm.length,b64:pcm.toString('base64')});}return {chunks};}};
}

test('lease renew and polling continue while ASR is blocked and stop drops its late result',async()=>{
 let finish!:(r:any)=>void;const windows:AsrWindow[]=[];
 const h=harness({asrAdapter:{transcribe(window){windows.push(window);return new Promise(resolve=>{finish=resolve;});}}});
 await h.hearing.target('example.media');h.set(h.chunks());await h.hearing.poll();h.set(h.chunks());await h.hearing.poll();
 assert.equal(windows.length,1);assert.equal(Buffer.from(windows[0].pcmBase64,'base64').length,512000);
 h.advance(9000);h.set({});await h.hearing.tick();assert.ok(h.commands.some(c=>c.command==='hearing-renew'));assert.equal(h.hearing.context().status.asrState,'transcribing');
 await h.hearing.stop('paused');finish({segments:[{text:'old source',startMs:0,endMs:1000}]});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.hearing.context().transcript,[]);assert.equal(h.hearing.context().status.active,false);
});

test('newer source wins even when old stop is delayed',async()=>{
 let release!:()=>void;let stops=0;const started:string[]=[];
 const h=harness({device:{async hearing(command,args){if(command==='hearing-stop'&&++stops===1)await new Promise<void>(resolve=>{release=resolve;});if(command==='hearing-start')started.push(String(args.package));return {...evidence,sessionId:String(args.package??'session'),active:true};}}});
 await h.hearing.target('example.original');const old=h.hearing.target('example.old');await h.hearing.target('example.new');release();await old;
 assert.equal(h.hearing.context().status.package,'example.new');assert.deepEqual(started,['example.original','example.new']);await h.hearing.stop();
});

test('duplicate data is ignored and reordering or missing audio is explicit evidence',async()=>{
 const h=harness();await h.hearing.target('example.media');h.set({events:[{seq:2,type:'final',text:'second',startMs:500,endMs:1000},{seq:1,type:'partial',text:'first',startMs:0,endMs:500}]});await h.hearing.poll();await h.hearing.poll();
 const context=h.hearing.context();assert.equal(context.transcript.filter(e=>e.text==='second').length,1);assert.ok(context.transcript.some(e=>e.kind==='gap'&&e.reason==='event-out-of-order'));
 h.set({chunks:[{...h.chunks(1).chunks[0],uid:10001}]});await h.hearing.poll();h.set({chunks:[{...h.chunks(1).chunks[0],uid:10002}]});await h.hearing.poll();assert.equal(h.hearing.context().status.active,false);assert.equal(h.hearing.context().status.reason,'chunk-uid-changed');
});

test('native permission failure remains explicit and never starts microphone or ASR',async()=>{
 const commands:string[]=[];const h=harness({device:{async hearing(command){commands.push(command);return {...evidence,status:'projection_permission_required'};}}});
 await h.hearing.target('example.media');assert.equal(h.hearing.context().status.state,'projection_permission_required');assert.equal(h.hearing.context().status.reason,'projection_permission_required');assert.equal(h.hearing.context().status.active,false);assert.deepEqual(commands,['hearing-start']);
});

test('queue is bounded under overload, gaps break PCM continuity, and context contains no raw PCM',async()=>{
 let calls=0;const h=harness({windowMs:12000,asrAdapter:{transcribe(){calls++;return new Promise(()=>{});}}});await h.hearing.target('example.media');
 for(let i=0;i<10;i++){h.set(h.chunks(8));await h.hearing.poll();}
 const context=h.hearing.context();assert.equal(calls,1);assert.ok(context.status.queuedWindows<=2);assert.ok(context.transcript.some(e=>e.reason==='asr-backpressure-window-dropped'));assert.ok(!JSON.stringify(context).includes('pcmBase64'));
 h.advance(121000);assert.deepEqual(h.hearing.context().transcript,[]);await h.hearing.stop();
});

test('an abort-ignoring ASR adapter cannot create unbounded in-flight work across restarts',async()=>{
 let calls=0;let release!:(r:any)=>void;const h=harness({asrAdapter:{transcribe(){calls++;return new Promise(resolve=>{release=resolve;});}}});
 await h.hearing.target('example.media');for(let i=0;i<2;i++){h.set(h.chunks());await h.hearing.poll();}assert.equal(calls,1);
 await h.hearing.stop('paused');await h.hearing.target('example.media');for(let i=0;i<2;i++){h.set(h.chunks());await h.hearing.poll();}assert.equal(calls,1);
 release({segments:[{text:'discard me',startMs:0,endMs:1000}]});await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,2);assert.ok(!h.hearing.context().transcript.some(e=>e.text==='discard me'));await h.hearing.stop();
});

test('host expiry invalidates capture even when renewal is hung',async()=>{
 let now=0;const commands:string[]=[];const hearing=new ContinuousHearing({clock:{now:()=>now,setTimeout:()=>0,clearTimeout:()=>{}},device:{async hearing(command){commands.push(command);if(command==='hearing-renew')return new Promise(()=>{});return {...evidence,sessionId:'one',active:true};}}});
 await hearing.target('example.media');now=9000;void hearing.tick();await Promise.resolve();now=21000;await hearing.tick();assert.equal(hearing.context().status.active,false);assert.equal(hearing.context().status.reason,'lease-expired');assert.ok(commands.includes('hearing-stop'));
});

test('an adapter error does not wedge future transcription',async()=>{
 let calls=0;const h=harness({windowMs:12000,asrAdapter:{transcribe(){calls++;if(calls===1)throw new Error('synthetic failure');return Promise.resolve({segments:[]});}}});await h.hearing.target('example.media');
 for(let i=0;i<4;i++){h.set(h.chunks(8));await h.hearing.poll();await new Promise(resolve=>setImmediate(resolve));}
 assert.ok(calls>=2);assert.ok(h.hearing.context().transcript.some(e=>e.reason==='asr-error: synthetic failure'));await h.hearing.stop();
});

test('overlap dedup matches timestamp and text but retains a genuine later repetition',async()=>{
 const h=harness({asrAdapter:{async transcribe(window){return {segments:window.startSample===0?[{text:'Hello world.',startMs:14500,endMs:15500}]:[{text:'Hello world',startMs:14500,endMs:15500},{text:'Hello world.',startMs:18000,endMs:19000}]};}}});await h.hearing.target('example.media');
 for(const count of [8,8,8,6]){h.set(h.chunks(count));await h.hearing.poll();await new Promise(resolve=>setImmediate(resolve));}
 const entries=h.hearing.context().transcript.filter(e=>e.source==='local-asr');assert.equal(entries.length,2);assert.equal(entries[0].startMs,14500);assert.equal(entries[1].startMs,18000);await h.hearing.stop();
});

test('late ASR text retains capture age rather than masquerading as recent audio',async()=>{
 let finish!:(r:any)=>void;const h=harness({asrAdapter:{transcribe(){return new Promise(resolve=>{finish=resolve;});}}});await h.hearing.target('example.media');for(let i=0;i<2;i++){h.set(h.chunks());await h.hearing.poll();}
 h.advance(121000);finish({segments:[{text:'stale speech',startMs:0,endMs:1000}]});await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(h.hearing.context().transcript,[]);await h.hearing.stop();
});

test('a reported PCM gap discards the old incomplete window instead of stitching missing audio',async()=>{
 const windows:AsrWindow[]=[];const h=harness({asrAdapter:{async transcribe(window){windows.push(window);return {segments:[]};}}});await h.hearing.target('example.media');h.set(h.chunks());await h.hearing.poll();h.set({...h.chunks(),chunkGap:true});await h.hearing.poll();assert.equal(windows.length,0);h.set(h.chunks());await h.hearing.poll();assert.equal(windows.length,1);assert.equal(windows[0].startSample,128000);assert.ok(h.hearing.context().transcript.some(e=>e.reason==='native-pcm-retention-gap'));await h.hearing.dispose();await assert.rejects(h.hearing.target('example.media'),/disposed/);
});

test('a late start is stopped by its own session id without changing the new source',async()=>{
 let finish!:(r:any)=>void;const calls:{command:string;args:any}[]=[];const h=harness({device:{async hearing(command,args){calls.push({command,args});if(command==='hearing-start'&&args.package==='example.old')return new Promise(resolve=>{finish=resolve;});return {...evidence,active:true,sessionId:'new-session'};}}});
 const old=h.hearing.target('example.old');await new Promise(resolve=>setImmediate(resolve));await h.hearing.target('example.new');finish({...evidence,active:true,sessionId:'old-session'});await old;assert.equal(h.hearing.context().status.package,'example.new');assert.ok(calls.some(c=>c.command==='hearing-stop'&&c.args.sessionId==='old-session'));await h.hearing.stop();
});

test('unsafe capture acknowledgements are rejected and explicitly stopped, not labelled listening',async()=>{
 const calls:string[]=[];const h=harness({device:{async hearing(command){calls.push(command);return {...evidence,source:'microphone',microphoneUsed:true,sessionId:'unsafe',active:true,state:'listening'};}}});await h.hearing.target('example.media');assert.equal(h.hearing.context().status.state,'unsafe-capture-source');assert.equal(h.hearing.context().status.active,false);assert.deepEqual(calls,['hearing-start','hearing-stop']);
});

test('native mode does not request, consume, or transcribe host PCM even if chunks are supplied',async()=>{
 let calls=0;const h=harness({hostProcessing:()=>false,asrAdapter:{async transcribe(){calls++;return {segments:[]};}}});await h.hearing.target('example.media');for(let i=0;i<2;i++){h.set(h.chunks());await h.hearing.poll();}h.advance(9000);await h.hearing.tick();assert.equal(calls,0);assert.equal(h.hearing.context().evidence.audio,null);assert.ok(h.commands.filter(c=>c.command!=='hearing-stop').every(c=>c.args.hostProcessing===false));await h.hearing.stop();
});

test('the default is native-only and disabling host mode aborts in-flight ASR without accepting late text',async()=>{
 let enabled=true;let signal!:AbortSignal;let finish!:(r:any)=>void;const h=harness({hostProcessing:()=>enabled,asrAdapter:{transcribe(_window,s){signal=s;return new Promise(resolve=>{finish=resolve;});}}});await h.hearing.target('example.media');for(let i=0;i<2;i++){h.set(h.chunks());await h.hearing.poll();}enabled=false;h.set({});await h.hearing.tick();assert.equal(signal.aborted,true);finish({segments:[{text:'must disappear',startMs:0,endMs:1000}]});await new Promise(resolve=>setImmediate(resolve));assert.ok(!h.hearing.context().transcript.some(e=>e.text==='must disappear'));await h.hearing.stop();
 const defaults=harness({hostProcessing:undefined});await defaults.hearing.target('example.media');assert.equal(defaults.commands[0].args.hostProcessing,false);await defaults.hearing.stop();
});

test('dispose owns adapter cleanup while ordinary stop preserves an idle adapter',async()=>{
 let disposed=0;let closed=0;const h=harness({asrAdapter:{async transcribe(){return {segments:[]};},async dispose(){disposed++;},close(){closed++;}}});await h.hearing.target('example.media');await h.hearing.stop('paused');assert.equal(disposed,0);await h.hearing.dispose();assert.equal(disposed,1);assert.equal(closed,0);
 const fallback=harness({asrAdapter:{async transcribe(){return {segments:[]};},close(){closed++;}}});await fallback.hearing.dispose();assert.equal(closed,1);
});

test('ASR results expose an explicit text/evidence allowlist, never arbitrary PCM-bearing fields',async()=>{
 const h=harness({asrAdapter:{async transcribe(){return {segments:[{text:'fixture transcript',startMs:0,endMs:1000,pcmBase64:'SECRET_PCM',confidence:0.9,uncertain:false} as any]};}}});await h.hearing.target('example.media');for(let i=0;i<2;i++){h.set(h.chunks());await h.hearing.poll();}await new Promise(resolve=>setImmediate(resolve));assert.ok(!JSON.stringify(h.hearing.context()).includes('SECRET_PCM'));assert.equal(h.hearing.context().transcript[0].text,'fixture transcript');await h.hearing.dispose();
});

test('invalid numeric windows cannot disable the memory bound and native gaps retain their own evidence',async()=>{
 assert.throws(()=>harness({windowMs:Number.NaN}),/finite/);const h=harness();await h.hearing.target('example.media');h.set({events:[{seq:1,kind:'gap',text:'recognizer-reset',startMs:7000,endMs:9000}]});await h.hearing.poll();const gap=h.hearing.context().transcript[0];assert.equal(gap.source,'native');assert.equal(gap.seq,1);assert.equal(gap.startMs,7000);assert.equal(gap.endMs,9000);assert.equal(gap.reason,'recognizer-reset');await h.hearing.dispose();
});

test('hearing requires an explicit target and preserves partial evidence without promoting it',async()=>{
 const commands:string[]=[];let now=1000;
 const hearing=new ContinuousHearing({clock:{now:()=>now,setTimeout:()=>0,clearTimeout:()=>{}},device:{async hearing(command,args){commands.push(command);return command==='hearing-start'?{sessionId:'one',active:true,state:'listening',source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false}:{sessionId:'one',active:true,source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,events:[{seq:1,type:'partial',text:'未完',startMs:0,endMs:500}]};}}});
 assert.equal(hearing.context().status.state,'idle');assert.deepEqual(commands,[]);
 await hearing.target('example.media');await hearing.poll();
 assert.equal(hearing.context().transcript[0].kind,'partial');
 assert.equal(hearing.context().interpretation,null);
 await hearing.stop('paused');assert.equal(hearing.context().status.state,'paused');
 assert.deepEqual(commands,['hearing-start','hearing-poll','hearing-stop']);
});

test('native partials are deduplicated in place and cleared once final speech arrives',async()=>{
 const h=harness();await h.hearing.target('example.media');
 h.set({events:[
  {seq:1,type:'partial',text:'大家',startMs:0,endMs:500},
  {seq:2,type:'partial',text:'大家好',startMs:0,endMs:1000},
  {seq:3,type:'partial',text:'大家好今天看视频',startMs:0,endMs:1500},
 ]});
 await h.hearing.poll();
 let partials=h.hearing.context().transcript.filter(e=>e.kind==='partial');
 assert.equal(partials.length,1);
 assert.equal(partials[0].text,'大家好今天看视频');
 h.set({events:[{seq:4,type:'final',text:'大家好今天看视频',startMs:0,endMs:1600}]});
 await h.hearing.poll();
 const transcript=h.hearing.context().transcript;
 assert.equal(transcript.filter(e=>e.kind==='partial').length,0);
 assert.equal(transcript.filter(e=>e.kind==='final').length,1);
 await h.hearing.dispose();
});

test('long sessions roll expired finals into earlierInSession, preserve cross-app archive on switch, and wipe on pause',async()=>{
 const h=harness({windowMs:6000,overlapMs:1500,asrAdapter:{async transcribe(w){return {segments:[{text:'前段剧情很精彩',startMs:w.startSample/16,endMs:w.startSample/16+4000,emotion:'happy',audioEvents:['BGM','Laughter'],acoustic:'speech+bgm'}]};}}});
 await h.hearing.target('example.media');
 h.set(h.chunks(6));await h.hearing.poll();await new Promise(resolve=>setImmediate(resolve));
 const live=h.hearing.context().transcript.find(e=>e.source==='local-asr');
 assert.equal(live?.emotion,'happy');
 assert.deepEqual(live?.audioEvents,['BGM','Laughter']);
 assert.equal(live?.acoustic,'speech+bgm');
 h.advance(125000);
 const rolled=h.hearing.context();
 assert.deepEqual(rolled.transcript,[]);
 assert.equal(rolled.earlierInSession?.length,1);
 assert.match(rolled.earlierInSession![0].text,/前段剧情很精彩/);
 assert.deepEqual(rolled.earlierInSession![0].emotions,['happy']);
 await h.hearing.target('com.tencent.mobileqq');
 const switched=h.hearing.context();
 assert.equal(switched.recentArchive?.length,1);
 assert.equal(switched.recentArchive![0].package,'example.media');
 await h.hearing.stop('paused');
 assert.equal(h.hearing.context().recentArchive,undefined);
 await h.hearing.dispose();
});

test('memory-only recentAudioClip produces valid WAV without leaking into context and wipes on stop',async()=>{
 const h=harness({windowMs:6000});await h.hearing.target('com.example.piliplus');
 const pcm=Buffer.alloc(32000);
 for(let i=0;i<16000;i++) pcm.writeInt16LE(Math.round(Math.sin((2*Math.PI*440*i)/16000)*8000),i*2);
 h.set({chunks:[{seq:1,package:'com.example.piliplus',uid:10001,startSample:0,endSample:16000,bytes:pcm.length,b64:pcm.toString('base64'),rms:0.15,peak:8000}]});
 await h.hearing.poll();
 assert.ok(!JSON.stringify(h.hearing.context()).includes('wavBase64'));
 const clip=h.hearing.recentAudioClip(8);
 assert.ok(clip);
 const wav=Buffer.from(clip!.wavBase64,'base64');
 assert.equal(wav.subarray(0,4).toString('ascii'),'RIFF');
 assert.equal(wav.subarray(8,12).toString('ascii'),'WAVE');
 assert.equal(clip!.durationMs,1000);
 await h.hearing.stop('paused');
 assert.equal(h.hearing.recentAudioClip(8),null);
 await h.hearing.dispose();
});

test('configurable 30s lease gives wider renewal tolerance while still expiring at lease boundary',async()=>{
 let now=0;const commands:{command:string;args:any}[]=[];let failRenew=true;
 const hearing=new ContinuousHearing({
  leaseMs:30000,
  clock:{now:()=>now,setTimeout:()=>0,clearTimeout:()=>{}},
  device:{async hearing(command,args){
   commands.push({command,args});
   if(command==='hearing-start')return {...evidence,sessionId:'s30',active:true,state:'running'};
   if(command==='hearing-renew'&&failRenew)throw new Error('transient timeout');
   return {...evidence,sessionId:'s30',active:true,state:'running'};
  }},
 });
 await hearing.target('example.media');
 assert.equal(commands[0].args.leaseMs,30000);
 // At 19s a failed renew must NOT kill a 30s lease prematurely; recovery at 22s succeeds.
 now=19000;await hearing.tick();
 assert.equal(hearing.context().status.active,true,'transient renew failure at 19s should not abort a 30s lease');
 failRenew=false;now=22000;await hearing.tick();
 assert.equal(hearing.context().status.active,true);
 assert.equal(commands.filter(c=>c.command==='hearing-renew').at(-1)?.args.leaseMs,30000);
 // Still fails closed once 30s elapses without renewal.
 failRenew=true;now=52500;await hearing.tick();
 assert.equal(hearing.context().status.active,false);
 assert.equal(hearing.context().status.reason,'lease-expired');
 await hearing.dispose();
});
