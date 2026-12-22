import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {AssetLibrary} from '../src/assets.js';
import {Store} from '../src/store.js';
import {ReadingLibrary} from '../src/reading.js';
const python=process.env.PHONE_READING_PYTHON;
test('attachment frames stay separate from phone coordinates; cropped reads cannot complete the original image', {skip:!python},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'phone-reading-image-'));const store=new Store(directory);
 try{
  const source=join(directory,'synthetic.png');const made=spawnSync(python!,['-c',"from PIL import Image;import sys;Image.new('RGB',(4,4),(30,60,90)).save(sys.argv[1])",source],{stdio:'inherit'});assert.equal(made.status,0);
  const assets=new AssetLibrary(store);const asset=assets.add({title:'Synthetic pixel fixture',filename:'fixture.png',origin:'synthetic-test',data:readFileSync(source)});
  const reading=new ReadingLibrary(assets,{store,bundledPython:python!});
  const cropped=await reading.read(asset.id,{crop:{x:2,y:2,width:2,height:2}});
  assert.equal(cropped.complete,false);assert.equal(cropped.coverage.scope,'crop');assert.equal(cropped.frames[0].coverage.areaRatio,.25);
  const first=await reading.read(asset.id,{tile:{width:2,height:2}});
  assert.equal(first.frames.length,3);assert.equal(first.complete,false);assert.equal(first.coverage.readUnits,0);
  for(const frame of first.frames){assert.equal(frame.source,'attachment');assert.equal(frame.phoneActionable,false);assert.equal(frame.scale,1);assert.ok(frame.data.startsWith('iVBOR'));}
  const next=await reading.read(asset.id,{tile:{width:2,height:2}});
  assert.equal(next.frames.length,1);assert.equal(next.complete,true);assert.equal(next.coverage.readUnits,1);assert.equal(next.coverage.readFragments,4);
  await assert.rejects(reading.read(asset.id,{crop:{x:-1,y:0,width:2,height:2}}),/CROP/);
 }finally{store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-reading-image-'));rmSync(directory,{recursive:true,force:true});}
});
