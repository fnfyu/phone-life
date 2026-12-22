import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve,dirname,basename} from 'node:path';
import {Store} from '../src/store.js';import {AssetLibrary} from '../src/assets.js';import {CompanionContent} from '../src/content.js';
function fixture(run:(content:CompanionContent,store:Store)=>Promise<void>|void){const dir=mkdtempSync(join(tmpdir(),'phone-life-content-'));const store=new Store(dir);const c=store.config();store.saveConfig({...c,dataConsent:true,allowVoice:true,allowAttachmentReading:true});return Promise.resolve().then(()=>run(new CompanionContent(store,new AssetLibrary(store)),store)).finally(()=>{store.close();assert.equal(dirname(resolve(dir)).toLowerCase(),resolve(tmpdir()).toLowerCase());assert.ok(basename(dir).startsWith('phone-life-content-'));rmSync(dir,{recursive:true,force:true});});}
const wav=Buffer.from('RIFFfixtureWAVEreference');
test('original reading reports extraction coverage, never verified understanding',()=>fixture(async(content,store)=>{
 store.saveConfig({...store.config(),readingPythonPath:join(process.cwd(),'.venv-reading','Scripts','python.exe')});
 const {asset}=content.ingest({title:'original note',filename:'note.txt',data:Buffer.from('第一段：这是一份原件。\n第二段：内容尚需同一个脑理解。')});
 const result=await content.read(asset.id,{limit:3});assert.ok(result.units.some(unit=>unit.text.includes('第一段')));assert.equal(result.complete,true);
 const status=content.readingStatus().find(item=>item.assetId===asset.id);assert.equal(status?.extractionOnly,true);assert.equal(status?.understandingVerified,false);
 assert.equal(Buffer.from(content.preview(asset.id).data,'base64').toString('utf8').includes('第二段'),true);
}));
test('reading uses an explicitly supplied bundled interpreter when the user did not override its path',()=>fixture(async(_content,store)=>{
 store.saveConfig({...store.config(),readingPythonPath:'',pythonPath:'python',allowAttachmentReading:true});
 const assets=new AssetLibrary(store);const original=assets.add({title:'Bundled reader fixture',filename:'note.txt',origin:'synthetic-test',data:Buffer.from('Bundled Python may read this local text.')});
 const content=new CompanionContent(store,assets,{bundledPython:join(process.cwd(),'.venv-reading','Scripts','python.exe')});
 const result=await content.read(original.id,{limit:1});assert.equal(result.units[0].text,'Bundled Python may read this local text.');
}));
test('conversion without a selected reference does not silently use a default voice',()=>fixture(async(content)=>{
 const {asset}=content.ingest({title:'source',filename:'source.wav',data:wav});
 const result=await content.convert(asset.id,undefined,'speech');assert.equal(result.status,'needs-reference');assert.equal(content.voiceStatus().needsReference,true);
}));
test('an explicit arbitrary audio asset cannot override the owner-authorized reference',async()=>fixture(async(content)=>{
 const authorized=content.ingest({title:'authorized timbre',filename:'reference.wav',data:wav,asVoiceReference:true,referenceAuthorized:true}).asset;
 const unrelated=content.ingest({title:'unrelated singing source',filename:'source.wav',data:Buffer.from('RIFFotheraudio')}).asset;
 const result=await content.convert(unrelated.id,'33333333-3333-4333-8333-333333333333','speech');assert.ok(authorized.id);assert.equal(result.status,'invalid-input');
}));
test('authorized reference upload stays private and updates only the reference configuration',()=>fixture((content,store)=>{
 const before=structuredClone(store.config());const result=content.ingest({title:'my authorized reference',filename:'voice.wav',data:wav,asVoiceReference:true,referenceAuthorized:true});
 assert.equal(result.asset.kind,'audio');assert.equal(result.asset.shareable,false);assert.equal(store.config().voiceReferenceAssetId,result.asset.id);
 assert.deepEqual(store.config().budget,before.budget);assert.deepEqual(store.config().models,before.models);assert.equal(store.config().allowAutoMessages,before.allowAutoMessages);
 assert.throws(()=>content.ingest({title:'unconfirmed',filename:'voice.wav',data:wav,asVoiceReference:true}));
}));
