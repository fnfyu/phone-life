import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {LifeNotebook} from '../src/notebook.js';

function fixture(){const directory=mkdtempSync(join(tmpdir(),'phone-memory-context-'));const store=new Store(directory);return {directory,store,close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-memory-context-'));rmSync(directory,{recursive:true,force:true});}};}

test('recent derived logs cannot crowd an older matched long-term correction out of decision context',()=>{
 const f=fixture();try{
  const folder=join(f.directory,'notebook','user');mkdirSync(folder,{recursive:true});const file=join(folder,'astronomy.md');writeFileSync(file,'# 星空观察\n\n主人手写的天文兴趣：喜欢安静观察星座，不要仅因播放控件没变就放弃。');utimesSync(file,new Date('2001-01-01'),new Date('2001-01-01'));
  const now=new Date().toISOString();f.store.writeDiary('星空观察：看到了第一段字幕');f.store.remember('episodic','星空观察：刚刚点击了播放',0.4,0.5,'fixture');
  f.store.set('mediaSessions',[{id:'sky-media',title:'星空观察',package:'com.example.video',startedAt:now,endedAt:now,sampleCount:3,observedSeconds:5,samples:[{at:now,text:'星空观察'}],audio:'not-captured',evidence:'sparse-frames-and-visible-text',status:'observed'}]);
  const memory=new LifeNotebook(f.store);memory.sync();const oldTop=memory.search('星空观察',3);
  assert.equal(oldTop.some(d=>d.path==='user/astronomy.md'),false,'reproduce the actual old top3 caller losing durable memory to newer logs');
  const recalled=memory.recallContext(['星空观察'],8);
  assert.ok(recalled.some(d=>d.path==='user/astronomy.md'&&d.excerpt.includes('主人手写的天文兴趣')),'context recall must reserve the matching durable correction');
  assert.ok(recalled.length<=8);assert.deepEqual(memory.search('星空观察',3),oldTop,'interactive search order must not be silently changed');
 }finally{f.close();}
});

test('context recall deduplicates queries, prefers knowledge/person/interest over journals, and remains bounded',()=>{
 const f=fixture();try{
  f.store.remember('interest','星空观察：喜欢辨认星座',0.8,0.8,'fixture');f.store.remember('semantic','星空观察：地球自转影响星星方位',0.8,0.9,'fixture');f.store.rememberCompanion('friend',{name:'星空观察同伴',fact:'喜欢聊星座'});
  f.store.writeDiary('星空观察：今天又点击播放');const memory=new LifeNotebook(f.store);memory.sync();
  const recalled=memory.recallContext(['星空观察','星空观察',''],3);assert.equal(new Set(recalled.map(d=>d.path)).size,recalled.length);assert.equal(recalled.length,3);
  assert.ok(recalled.some(d=>d.category==='people'));assert.ok(recalled.some(d=>d.path.startsWith('memories/interest')));assert.ok(recalled.some(d=>d.path.startsWith('memories/semantic')));assert.equal(recalled.some(d=>d.category==='journal'),false);
  assert.deepEqual(memory.recallContext(['星空观察'],0),[]);assert.deepEqual(memory.recallContext([],8),[]);
 }finally{f.close();}
});
