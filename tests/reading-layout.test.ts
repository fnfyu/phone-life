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
const node=process.env.PHONE_READING_LO_NODE,cli=process.env.PHONE_READING_LO_CLI;
test('explicit bundled LibreOffice layout reads actual rendered Word pages without claiming logical coverage', {skip:!python||!node||!cli}, async()=>{
 const directory=mkdtempSync(join(tmpdir(),'phone-reading-layout-'));const store=new Store(directory);
 try{
  const source=join(directory,'synthetic.docx');
  const made=spawnSync(python!,['-c',"from docx import Document;import sys;d=Document();d.add_paragraph('SYNTHETIC LAYOUT BODY');d.save(sys.argv[1])",source],{stdio:'inherit'});assert.equal(made.status,0);
  const assets=new AssetLibrary(store);const asset=assets.add({title:'Synthetic layout fixture',filename:'fixture.docx',origin:'synthetic-test',data:readFileSync(source)});
  const reading=new ReadingLibrary(assets,{store,bundledPython:python!,bundledLibreOffice:{node:node!,cli:cli!}});
  const result=await reading.read(asset.id,{layout:true});
  assert.equal(result.units[0].kind,'page');assert.equal(result.totalUnits,1);assert.ok(result.frames.length>0);
  assert.ok(result.units.some(unit=>unit.text.includes('SYNTHETIC LAYOUT BODY')));
  assert.equal(result.coverage.scope,'layout');assert.equal(result.evidence.sha256,asset.sha256);
  assert.ok(result.unsupported.some(item=>item.code==='LOGICAL_STRUCTURE_NOT_READ'));
 }finally{store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-reading-layout-'));rmSync(directory,{recursive:true,force:true});}
});
