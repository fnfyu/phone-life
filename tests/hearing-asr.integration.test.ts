import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {LocalAsrProcess, ContinuousHearing, type AsrWindow} from '../src/hearing.js';
const pythonPath=process.env.PHONE_ASR_PYTHON;
const exec=promisify(execFile);

test('Node adapter transcribes an explicit synthetic Mandarin fixture through the real offline CPU worker', {skip:!pythonPath||process.platform!=='win32',timeout:180000},async()=>{
 const script=`$ErrorActionPreference='Stop'; $voice=New-Object -ComObject SAPI.SpVoice; $voice.Voice=@($voice.GetVoices() | Where-Object {$_.GetDescription() -like '*Huihui*'})[0]; $stream=New-Object -ComObject SAPI.SpMemoryStream; $stream.Format.Type=18; $voice.AudioOutputStream=$stream; $voice.Rate=-1; $null=$voice.Speak('这是一段合成语音测试。今天下午三点，我们在图书馆见面。请记住会议时间，不要打开麦克风。'); [Convert]::ToBase64String([byte[]]$stream.GetData())`;
 const {stdout}=await exec('pwsh',['-NoProfile','-Command',script],{maxBuffer:2000000,encoding:'utf8',timeout:30000});
 const window:AsrWindow={pcmBase64:stdout.trim(),sampleRate:16000,startSample:32000,sessionId:'synthetic-fixture',package:'example.synthetic'};
 const modelPath=fileURLToPath(new URL('../.venv-asr/models/faster-whisper-small/536b0662742c02347bc0e980a01041f333bce120',import.meta.url));
 const asr=new LocalAsrProcess({pythonPath:pythonPath!,modelPath,language:'zh'});
 try {
  const before=await asr.health();assert.equal(before.available,true);assert.equal(before.loaded,false);
  const started=performance.now();const result=await asr.transcribe(window,new AbortController().signal);const elapsedMs=Math.round(performance.now()-started);
  const text=result.segments.map(s=>s.text).join('');for(const anchor of ['下午','三点','图书馆','麦克风'])assert.ok(text.includes(anchor),text);
  assert.ok(result.segments.every(s=>s.startMs>=2000));assert.equal((await asr.health()).loaded,true);
  const evidence={fixture:'explicit synthetic Microsoft Huihui Desktop; in-memory only',scope:'Node→real Python worker→CPU ASR, not device/APK acceptance',audioDurationMs:Buffer.from(window.pcmBase64,'base64').length/32,elapsedMs,result};
  writeFileSync(fileURLToPath(new URL('../.venv-asr/node-synthetic-acceptance.json',import.meta.url)),JSON.stringify(evidence,null,2),'utf8');console.log(JSON.stringify(evidence));
  const controller=new AbortController();const pending=asr.transcribe(window,controller.signal);await assert.rejects(asr.health(),/busy/);controller.abort();await assert.rejects(pending,/cancelled/);
  assert.equal((await asr.health()).loaded,false);asr.close();assert.equal((await asr.health()).available,true);
  const active=asr.transcribe(window,new AbortController().signal);const closed=assert.rejects(active,/closed/);
  const integrated=new ContinuousHearing({device:{async hearing(){throw new Error('No device is accessed in this synthetic lifecycle test');}},asrAdapter:asr});
  await integrated.dispose();await closed;await assert.rejects(asr.health(),/disposed/);
 }finally{asr.dispose();}
 await assert.rejects(asr.health(),/disposed/);
 const limited=new LocalAsrProcess({pythonPath:pythonPath!,modelPath,language:'zh',timeoutMs:1000});
 try {await assert.rejects(limited.transcribe(window,new AbortController().signal),/timed out/);}finally{limited.dispose();}
});
