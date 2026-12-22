import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { LifeNotebook } from '../src/notebook.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(),'life-notebook-test-'));
  const store = new Store(directory);
  const notebook = new LifeNotebook(store);
  return {directory,store,notebook,root:join(directory,'notebook'),done(){store.close();rmSync(directory,{recursive:true,force:true});}};
}

test('notebook renders Store history, people, memories, plans and sparse media without leaking unlisted fields',()=> {
  const f=fixture();
  try {
    f.store.writeDiary('今天在西湖散步，看到白鹭。','开心');
    f.store.rememberCompanion('friend',{name:'小林',fact:'喜欢手冲咖啡',pending:'周末聊摄影'});
    f.store.remember('interest','研究天文摄影与星云',0.8,0.9,'一次谈话');
    f.store.set('lifePlans',[{id:'plan-1',title:'学习吉他',why:'音乐爱好',nextStep:'练习和弦',status:'active',source:'human',createdAt:'2026-01-01',updatedAt:'2026-01-01',dueAt:null,secret:'DO_NOT_RENDER_PLAN'}]);
    f.store.set('mediaSessions',[{id:'video-1',title:'古典音乐',package:'example.video',summary:'稀疏画面可能关于巴赫',uncertainty:'只有两帧',audio:'not-captured',samples:[{at:'2026-01-01',text:'巴赫 BWV',image:'DO_NOT_RENDER_IMAGE'}],secret:'DO_NOT_RENDER_MEDIA'}]);
    const result=f.notebook.sync();
    assert.equal(result.root,f.root);
    assert.ok(result.documents>=6);
    assert.deepEqual(result.conflicts,[]);
    assert.ok(result.lastSyncedAt);
    assert.deepEqual(f.notebook.status(),result);
    const all=f.notebook.list();
    assert.equal(new Set(all.map(doc=>doc.path)).size,all.length);
    const contents=all.map(doc=>f.notebook.read(doc.path).content).join('\n');
    for(const expected of ['西湖散步','小林','手冲咖啡','天文摄影','学习吉他','稀疏画面','not a whole-video','BWV']) assert.ok(contents.includes(expected),expected);
    for(const secret of ['DO_NOT_RENDER_PLAN','DO_NOT_RENDER_MEDIA','DO_NOT_RENDER_IMAGE']) assert.ok(!contents.includes(secret),secret);
    const repeat=f.notebook.sync();
    assert.equal(repeat.documents,result.documents);
    assert.deepEqual(repeat.conflicts,[]);
    assert.deepEqual(f.notebook.list().map(doc=>doc.revision),all.map(doc=>doc.revision));
  } finally {f.done();}
});

test('daily journals include every row beyond Store 500-row cap and preserve historical days',()=> {
  const f=fixture();
  try {
    const insert=f.store.db.prepare('INSERT INTO journal(day,createdAt,content,mood,package,goalId,hash) VALUES(?,?,?,?,NULL,NULL,?)');
    for(let i=0;i<650;i++) insert.run('2020-01-01',`2020-01-01T00:${String(i).padStart(4,'0')}:00Z`,`历史第${i}条，持续观察不同的候鸟。`,'平静',`history-${i}`);
    insert.run('2021-02-03','2021-02-03T08:00:00Z','另一天的记录','','other-day');
    assert.equal(f.store.journalEntries(1000).length,500);
    f.notebook.sync();
    const history=f.notebook.list().filter(doc=>doc.path.startsWith('journal/2020-01-01')).map(doc=>f.notebook.read(doc.path).content).join('\n');
    assert.ok(history.includes('历史第0条'));
    assert.ok(history.includes('历史第649条'));
    assert.equal((history.match(/历史第/g)??[]).length,650);
    assert.ok(f.notebook.read('journal/2021-02-03.md').content.includes('另一天'));
  } finally {f.done();}
});

test('large daily histories are split into bounded Markdown documents without losing entries',()=> {
  const f=fixture();
  try {
    const insert=f.store.db.prepare('INSERT INTO journal(day,createdAt,content,mood,package,goalId,hash) VALUES(?,?,?,?,NULL,NULL,?)');
    f.store.db.exec('BEGIN');
    try {
      for(let i=0;i<1100;i++) insert.run('2019-01-01','2019-01-01T00:00:00Z',`archive-marker-${i}: `+'x'.repeat(1400),'',`large-${i}`);
      f.store.db.exec('COMMIT');
    } catch(error) {f.store.db.exec('ROLLBACK');throw error;}
    f.notebook.sync();
    const docs=f.notebook.list().filter(doc=>doc.path.startsWith('journal/2019-01-01'));
    assert.ok(docs.length>8);
    const combined=docs.map(doc=> {
      const content=f.notebook.read(doc.path).content;
      assert.ok(Buffer.byteLength(content)<1024*1024);
      return content;
    }).join('\n');
    assert.equal((combined.match(/archive-marker-/g)??[]).length,1100);
    assert.ok(combined.includes('archive-marker-0:'));
    assert.ok(combined.includes('archive-marker-1099:'));
  } finally {f.done();}
});

test('generated records use Store redaction while manual private note content remains exact',()=> {
  const f=fixture();
  try {
    const secret='Bearer super-secret-token-abcdef';
    f.store.set('lifePlans',[{id:'x',title:secret,why:'api_key=abcdefghi123456',nextStep:'call 1234567890123'}]);
    f.store.set('mediaSessions',[{id:'y',title:'media',summary:secret,samples:[{at:'now',text:'sk-abcdefghijklmnop'}]}]);
    f.notebook.sync();
    const generated=f.notebook.list().map(doc=>f.notebook.read(doc.path).content).join('\n');
    for(const value of ['super-secret-token-abcdef','abcdefghi123456','1234567890123','abcdefghijklmnop']) assert.ok(!generated.includes(value),value);
    assert.ok(generated.includes('Bearer [redacted]'));
    const manual=f.notebook.save('private/local.md',`# Private\n${secret}\n`);
    assert.equal(f.notebook.read(manual.path).content,manual.content);
  } finally {f.done();}
});

test('manual notes roundtrip exactly and survive restart, generated updates and read-imported edits',()=> {
  const f=fixture();
  try {
    const content='# 我的手账\n\n不要把这里的 prose 变为人物事实。\n\n喜欢咖啡和摄影 ☕\n';
    const created=f.notebook.save('personal/手账.md',content);
    assert.equal(created.content,content);
    assert.equal(created.category,'personal');
    assert.equal(created.title,'我的手账');
    assert.match(created.revision,/^[a-f0-9]{64}$/);
    assert.equal(f.notebook.read(created.path).revision,created.revision);
    const {content: _content,...readMetadata}=f.notebook.read(created.path);
    assert.deepEqual(f.notebook.list().find(doc=>doc.path===created.path),readMetadata);
    const edited=f.notebook.save(created.path,content+'第二天\n',created.revision);
    assert.notEqual(edited.revision,created.revision);
    const restarted=new LifeNotebook(f.store);
    restarted.sync();
    assert.equal(restarted.read(created.path).content,edited.content);
    writeFileSync(join(f.root,created.path),'# 磁盘编辑\n\n梵高的向日葵。\n');
    const imported=restarted.read(created.path);
    assert.equal(imported.title,'磁盘编辑');
    assert.ok(restarted.search('向日葵').some(doc=>doc.path===created.path));
    assert.equal(f.store.memories().length,0);
    assert.deepEqual(f.store.companionPeople(),[]);
    assert.equal(f.store.get('lifePlans'),undefined);
  } finally {f.done();}
});

test('sync imports externally created notes; relevance retrieval is bounded and handles Chinese and literal punctuation',()=> {
  const f=fixture();
  try {
    mkdirSync(join(f.root,'notes'));
    writeFileSync(join(f.root,'notes','coffee.md'),'# 手冲咖啡\n\n使用浅烘焙豆子。蓝山咖啡有坚果风味。\n');
    writeFileSync(join(f.root,'notes','music.md'),'# 音乐\n\n今天听了巴赫赋格。literal %_ needle\n');
    f.notebook.sync();
    assert.equal(f.notebook.search('咖啡')[0].path,'notes/coffee.md');
    assert.ok(f.notebook.search('蓝山咖啡')[0].excerpt.includes('蓝山咖啡'));
    assert.equal(f.notebook.search('巴赫 赋格',1).length,1);
    assert.equal(f.notebook.search('needle')[0].path,'notes/music.md');
    assert.equal(f.notebook.search('%_')[0].path,'notes/music.md');
    assert.deepEqual(f.notebook.search('zzzz-not-here'),[]);
    assert.deepEqual(f.notebook.search(''),[]);
    assert.deepEqual(f.notebook.search('咖啡',0),[]);
    assert.ok(f.notebook.search('咖啡',9999).length<=20);
    assert.ok(f.notebook.search('咖啡')[0].excerpt.length<=262);
  } finally {f.done();}
});

test('optimistic saves reject stale revisions and out-of-band edits even without expectedRevision',()=> {
  const f=fixture();
  try {
    const first=f.notebook.save('note.md','# Original\n');
    const second=f.notebook.save('note.md','# New\n',first.revision);
    assert.throws(()=>f.notebook.save('note.md','# stale\n',first.revision),/revision conflict/);
    assert.equal(f.notebook.read('note.md').content,second.content);
    writeFileSync(join(f.root,'note.md'),'# External\n秘密花园\n');
    assert.throws(()=>f.notebook.save('note.md','# would clobber\n'),/revision conflict/);
    assert.equal(readFileSync(join(f.root,'note.md'),'utf8'),'# External\n秘密花园\n');
    assert.ok(f.notebook.status().conflicts.some(conflict=>conflict.includes('ERROR:')&&conflict.includes('revision conflict')));
    const current=f.notebook.read('note.md');
    assert.equal(f.notebook.save('note.md','# Reviewed\n',current.revision).content,'# Reviewed\n');
    writeFileSync(join(f.root,'unindexed.md'),'# An external new note\n');
    assert.throws(()=>f.notebook.save('unindexed.md','# Collision\n'),/revision conflict/);
    assert.equal(f.notebook.read('unindexed.md').content,'# An external new note\n');
  } finally {f.done();}
});

test('user-modified generated files are never clobbered, and conflicts survive restart without unbounded proposals',()=> {
  const f=fixture();
  try {
    f.store.writeDiary('原始自动记录');
    f.notebook.sync();
    const day=new Date().toISOString().slice(0,10);
    const path=`journal/${day}.md`;
    const original=f.notebook.read(path);
    const human=original.content+'\n## 我的批注\n不要覆盖这个段落。\n';
    writeFileSync(join(f.root,path),human);
    f.store.writeDiary('后续自动记录');
    for(let i=0;i<8;i++) {
      const result=new LifeNotebook(f.store).sync();
      assert.ok(result.conflicts.some(conflict=>conflict.startsWith(path+':')));
      assert.equal(readFileSync(join(f.root,path),'utf8'),human);
    }
    assert.equal(readdirSync(join(f.root,'journal')).length,1);
    assert.ok(f.notebook.search('不要覆盖').some(doc=>doc.path===path));
    // Explicitly restoring the last generated revision releases the file.
    const current=f.notebook.read(path);
    f.notebook.save(path,original.content,current.revision);
    assert.deepEqual(f.notebook.sync().conflicts,[]);
    assert.ok(f.notebook.read(path).content.includes('后续自动记录'));
  } finally {f.done();}
});

test('save edits to generated docs and preexisting manual generated-path collisions are preserved',()=> {
  const f=fixture();
  try {
    writeFileSync(join(f.root,'README.md'),'# My own README\n我的目录\n');
    const initial=f.notebook.sync();
    assert.ok(initial.conflicts.some(conflict=>conflict.startsWith('README.md:')));
    assert.equal(f.notebook.read('README.md').content,'# My own README\n我的目录\n');
    const plan=f.notebook.read('plans/life-plans.md');
    f.notebook.save(plan.path,'# 我的计划\n先休息\n',plan.revision);
    f.store.set('lifePlans',[{id:'new',title:'go outside'}]);
    const result=f.notebook.sync();
    assert.ok(result.conflicts.some(conflict=>conflict.startsWith(plan.path+':')));
    assert.equal(f.notebook.read(plan.path).content,'# 我的计划\n先休息\n');
  } finally {f.done();}
});

test('disk deletions erase searchable prose and remain tombstoned across source updates and restart',()=> {
  const f=fixture();
  try {
    f.store.writeDiary('删除后不能复活的蜻蜓记录');
    f.notebook.save('private.md','# 私人自述\n紫色海豚是我的暗号\n');
    f.notebook.sync();
    const day=new Date().toISOString().slice(0,10);
    const path=`journal/${day}.md`;
    unlinkSync(join(f.root,path));
    unlinkSync(join(f.root,'private.md'));
    const result=f.notebook.sync();
    assert.ok(result.conflicts.some(conflict=>conflict.startsWith(path+':')&&conflict.includes('deleted locally')));
    assert.ok(!existsSync(join(f.root,path)));
    assert.equal(f.notebook.search('紫色海豚').length,0);
    assert.equal(f.notebook.search('蜻蜓').length,0);
    assert.ok(!f.notebook.list().some(doc=>doc.path==='private.md'));
    f.store.writeDiary('新来的蝴蝶记录');
    const restarted=new LifeNotebook(f.store);
    restarted.sync();
    assert.ok(!existsSync(join(f.root,path)));
    assert.throws(()=>restarted.read('private.md'),/not found/);
    const recreated=restarted.save('private.md','# 主动重建\n');
    assert.equal(restarted.read('private.md').content,recreated.content);
    assert.ok(existsSync(join(f.root,'private.md')));
  } finally {f.done();}
});

test('source deletion retires unedited generated documents but preserves edited documents',()=> {
  const f=fixture();
  try {
    const first=f.store.writeDiary('first source entry')!;
    f.store.remember('interest','删除这一条兴趣',0.8,1,'evidence');
    f.notebook.sync();
    const journal=`journal/${first.day}.md`;
    const interest=f.notebook.read('memories/interest.md');
    f.notebook.save(interest.path,interest.content+'\n人工补充不可删除\n',interest.revision);
    f.store.deleteDiary(first.id);
    f.store.deleteMemory(f.store.memories()[0].id);
    const result=f.notebook.sync();
    assert.ok(!existsSync(join(f.root,journal)));
    assert.equal(f.notebook.search('first source entry').length,0);
    assert.ok(f.notebook.read(interest.path).content.includes('人工补充'));
    assert.ok(result.conflicts.some(conflict=>conflict.startsWith(interest.path+':')));
  } finally {f.done();}
});

test('safe relative Markdown-only paths and valid bounded text are enforced, including Windows paths',()=> {
  const f=fixture();
  try {
    for(const path of ['../escape.md','a/../../escape.md','/absolute.md','C:/escape.md','C:\\escape.md','\\\\server\\share\\escape.md','a\\escape.md','./note.md','a//b.md','a/../b.md','note.txt','a.md:stream','NUL.md','COM1.md','a. /b.md','note.md/','x\0.md']) {
      assert.throws(()=>f.notebook.save(path,'no'),/path/i,path);
      assert.throws(()=>f.notebook.read(path),/path/i,path);
    }
    assert.throws(()=>f.notebook.save('huge.md','x'.repeat(1024*1024+1)),/1 MiB/);
    assert.throws(()=>f.notebook.save('binary.md','a\0b'),/NUL/);
    assert.throws(()=>f.notebook.save('bad-unicode.md','\ud800'),/Unicode/);
    const doc=f.notebook.save('正常 文件/随笔.md','# 合法\n');
    assert.equal(f.notebook.read(doc.path).content,doc.content);
    assert.ok(!existsSync(join(f.directory,'escape.md')));
  } finally {f.done();}
});

test('sync refuses oversized/binary disk files and records explicit status errors without advancing success time',()=> {
  const f=fixture();
  try {
    const good=f.notebook.sync();
    writeFileSync(join(f.root,'huge.md'),Buffer.alloc(1024*1024+1,65));
    assert.throws(()=>f.notebook.sync(),/1 MiB|oversized/);
    assert.equal(f.notebook.status().lastSyncedAt,good.lastSyncedAt);
    assert.ok(f.notebook.status().conflicts.some(conflict=>conflict.startsWith('ERROR:')));
    unlinkSync(join(f.root,'huge.md'));
    writeFileSync(join(f.root,'binary.md'),Buffer.from([0xff,0xfe,0]));
    assert.throws(()=>f.notebook.sync(),/encoded|UTF|NUL/i);
    unlinkSync(join(f.root,'binary.md'));
    assert.deepEqual(f.notebook.sync().conflicts,[]);
  } finally {f.done();}
});

test('directory symlinks/junctions cannot escape root through read, save, or sync',t=> {
  const f=fixture();
  const outside=mkdtempSync(join(tmpdir(),'life-notebook-outside-'));
  try {
    writeFileSync(join(outside,'secret.md'),'# Outside secret\n');
    try { symlinkSync(outside,join(f.root,'linked'),process.platform==='win32'?'junction':'dir'); }
    catch(error) {if(['EPERM','EACCES','ENOTSUP'].includes((error as NodeJS.ErrnoException).code??'')) {t.skip('symlink permission unavailable');return;}throw error;}
    assert.throws(()=>f.notebook.read('linked/secret.md'),/symlink/);
    assert.throws(()=>f.notebook.save('linked/new.md','no'),/symlink/);
    assert.throws(()=>f.notebook.sync(),/symlink/);
    assert.equal(readFileSync(join(outside,'secret.md'),'utf8'),'# Outside secret\n');
    assert.ok(!existsSync(join(outside,'new.md')));
    assert.equal(f.notebook.search('Outside secret').length,0);
    unlinkSync(join(f.root,'linked'));
  } finally {f.done();rmSync(outside,{recursive:true,force:true});}
});

test('root replacement with a symlink is rejected, not followed',t=> {
  const f=fixture();
  const outside=mkdtempSync(join(tmpdir(),'life-notebook-root-outside-'));
  try {
    rmSync(f.root,{recursive:true});
    try { symlinkSync(outside,f.root,process.platform==='win32'?'junction':'dir'); }
    catch(error) {if(['EPERM','EACCES','ENOTSUP'].includes((error as NodeJS.ErrnoException).code??'')){t.skip('symlink permission unavailable');return;}throw error;}
    assert.throws(()=>f.notebook.sync(),/symlink/);
    assert.throws(()=>f.notebook.save('new.md','no'),/symlink/);
    assert.throws(()=>new LifeNotebook(f.store),/symlink/);
    assert.deepEqual(readdirSync(outside),[]);
    unlinkSync(f.root);
  } finally {f.done();rmSync(outside,{recursive:true,force:true});}
});

test('legacy index schema migration is idempotent and merges duplicate metadata without altering manual files',()=> {
  const directory=mkdtempSync(join(tmpdir(),'life-notebook-migration-'));
  const store=new Store(directory);
  try {
    mkdirSync(join(directory,'notebook'));
    writeFileSync(join(directory,'notebook','keep.md'),'# Keep this\n手动记录\n');
    store.db.exec("CREATE TABLE notebook_documents(path TEXT,content TEXT,title TEXT); INSERT INTO notebook_documents VALUES('keep.md','legacy 1','old'),('KEEP.md','legacy 2','new')");
    const notebook=new LifeNotebook(store);
    assert.ok(notebook.status().conflicts.some(conflict=>conflict.includes('duplicate')));
    notebook.sync();
    const again=new LifeNotebook(store);
    again.sync();
    assert.equal(again.list().filter(doc=>doc.path.toLowerCase()==='keep.md').length,1);
    assert.equal(again.read('keep.md').content,'# Keep this\n手动记录\n');
    assert.equal(again.search('手动记录')[0].path,'keep.md');
    assert.equal(store.get('lifeNotebookSchema'),1);
  } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});

test('bounded scan rejects excessive depth before generating canonical documents',()=> {
  const f=fixture();
  try {
    mkdirSync(join(f.root,...Array(12).fill('deep')),{recursive:true});
    assert.throws(()=>f.notebook.sync(),/depth|path/);
    assert.ok(!existsSync(join(f.root,'README.md')));
    assert.ok(f.notebook.status().conflicts.some(conflict=>conflict.startsWith('ERROR:')));
  } finally {f.done();}
});

test('save refuses to exceed the live document budget rather than silently truncating list results',()=> {
  const f=fixture();
  try {
    const insert=f.store.db.prepare("INSERT INTO notebook_documents(path,pathKey,title,category,updatedAt,revision,content,searchText) VALUES(?,?,?,'notes','','r','','')");
    f.store.db.exec('BEGIN');
    try {
      for(let i=0;i<4096;i++) insert.run(`note-${i}.md`,`note-${i}.md`,`note ${i}`);
      f.store.db.exec('COMMIT');
    } catch(error) {f.store.db.exec('ROLLBACK');throw error;}
    assert.throws(()=>f.notebook.save('overflow.md','# Too many\n'),/budget/);
    assert.ok(!existsSync(join(f.root,'overflow.md')));
    assert.equal(f.notebook.list().length,4096);
  } finally {f.done();}
});

test('hardlinked Markdown is refused and external text is never indexed or overwritten',()=> {
  const f=fixture();
  const outside=join(f.directory,'outside.md');
  try {
    writeFileSync(outside,'# Outside hardlink\n');
    linkSync(outside,join(f.root,'linked.md'));
    assert.throws(()=>f.notebook.read('linked.md'),/non-regular|unsafe/);
    assert.throws(()=>f.notebook.save('linked.md','# No\n'),/non-regular|unsafe/);
    assert.throws(()=>f.notebook.sync(),/non-regular|unsafe/);
    assert.equal(readFileSync(outside,'utf8'),'# Outside hardlink\n');
    assert.deepEqual(f.notebook.search('Outside hardlink'),[]);
  } finally {f.done();}
});

test('case aliases are rejected on save/read and physical duplicates fail explicitly where supported',()=> {
  const f=fixture();
  try {
    f.notebook.save('Case.md','# Case\n');
    assert.throws(()=>f.notebook.save('case.md','# lower\n'),/casing/);
    assert.throws(()=>f.notebook.read('case.md'),/casing/);
    if(process.platform!=='win32') {
      writeFileSync(join(f.root,'case.md'),'# Physical duplicate\n');
      assert.throws(()=>f.notebook.sync(),/duplicate/);
    }
  } finally {f.done();}
});
