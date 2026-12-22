import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAction } from '../src/safety.js';
import { FIXED_KEYS } from '../src/types.js';

test('fixed keys parse without exposing arbitrary keycodes or shell',()=>{
 for(const key of FIXED_KEYS)assert.deepEqual(parseAction({kind:'key',key}),{kind:'key',key});
 for(const key of ['26','; reboot',26,null])assert.throws(()=>parseAction({kind:'key',key}));
 assert.throws(()=>parseAction({kind:'shell',command:'input keyevent 26'}));
});
test('long press supports node and integer coordinates with bounded duration',()=>{
 assert.deepEqual(parseAction({kind:'long_press',nodeId:'ui-0',duration:800}),{kind:'long_press',nodeId:'ui-0',duration:800});
 assert.deepEqual(parseAction({kind:'long_press',x:12,y:24,duration:500}),{kind:'long_press',x:12,y:24,duration:500});
 for(const duration of [0,499,3001,800.5,'800',null])assert.throws(()=>parseAction({kind:'long_press',x:12,y:24,duration}));
 for(const x of [-1,20001,1.5,Infinity])assert.throws(()=>parseAction({kind:'long_press',x,y:24,duration:800}));
});

// Runtime/safety behavior uses the same real Store fixture as other action tests.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Safety } from '../src/safety.js';
import { defaultConfig, type Observation } from '../src/types.js';
test('long press resolves approved node and new keys do not bypass sensitive guards',()=>{
 const dir=mkdtempSync(join(tmpdir(),'phone-fixed-'));const store=new Store(dir);
 try {
  const c=structuredClone(defaultConfig);c.serial='fixture';c.allowApps=['org.example.reader'];
  const o:Observation={serial:'fixture',connected:true,package:'org.example.reader',battery:80,temperature:30,width:100,height:200,ui:[{id:'ui-0',text:'阅读',description:'',resourceId:'',className:'Button',package:'org.example.reader',bounds:[10,20,30,40],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'fixed'};
  const safety=new Safety(store);const v=safety.check({kind:'long_press',nodeId:'ui-0',duration:800},o,c,null);
  assert.equal(v.allowed,true);
  assert.deepEqual(v.action,{kind:'long_press',nodeId:'ui-0',x:20,y:30,duration:800});
  for(const key of ['recent','volume_up','volume_down','volume_mute','dpad_up','dpad_down','dpad_left','dpad_right'] as const)assert.equal(safety.check({kind:'key',key},o,c,null).allowed,true);
   o.ui.push({...o.ui[0],id:'ui-1',editable:true,focused:true});for(const key of ['dpad_up','dpad_down','dpad_left','dpad_right'] as const)assert.equal(safety.check({kind:'key',key},o,c,null).allowed,true);o.ui.pop();
   for(const key of ['enter','dpad_center','camera','media_play_pause','tab','space','escape','menu','search','page_up','page_down','forward_delete'] as const)assert.equal(safety.check({kind:'key',key},o,c,null).allowed,true);
   assert.equal(safety.check({kind:'key',key:'power'},o,c,null).allowed,false);
  assert.equal(safety.check({kind:'key',key:'backspace'},o,c,null).allowed,true);
   assert.equal(safety.check({kind:'key',key:'power'},o,c,null).allowed,false);
  assert.equal(safety.check({kind:'long_press',x:100,y:20,duration:800},o,c,null).allowed,false);
  c.sensitiveApps.push(o.package);
  for(const key of ['recent','volume_up','volume_down','volume_mute','dpad_up','dpad_down','dpad_left','dpad_right','dpad_center','enter','camera','media_play_pause','tab','space','escape','menu','search','page_up','page_down','forward_delete','backspace','power'] as const)assert.equal(safety.check({kind:'key',key},o,c,null).allowed,false);
  assert.equal(safety.check({kind:'long_press',nodeId:'ui-0',duration:800},o,c,null).allowed,false);
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

import { Runtime } from '../src/runtime.js';
test('runtime decision parser accepts long press and every fixed key',()=>{
 const parse=(Runtime.prototype as any).decision;
 for(const action of [{kind:'long_press',nodeId:'ui-0',duration:800},...FIXED_KEYS.map(key=>({kind:'key',key}))])assert.deepEqual(parse.call({},JSON.stringify({reason:'fixture',outcome:'continue',action})).action,action);
});

import { spawnSync } from 'node:child_process';
test('controller maps long press and keys to exact fixed adb argv',()=>{
 const script=`
from android_controller import Controller, ControllerError
class FakeAdb:
    def __init__(self): self.calls=[]
    def text(self, serial, args):
         if args == ['get-state']: return 'device'
         if args == ['shell','dumpsys','window','policy']: return 'KeyguardServiceDelegate showing=false'
         return ''
    def run(self, serial, args, **kwargs): self.calls.append((serial,args)); return b''
a=FakeAdb(); c=Controller(a)
c.execute('fixture',dict(kind='long_press',x=12,y=24,duration=800))
assert a.calls[-1] == ('fixture',['shell','input','swipe','12','24','12','24','800'])
for key,code in [('recent','187'),('volume_up','24'),('volume_down','25'),('volume_mute','164'),('backspace','67'),('forward_delete','112'),('power','26'),('dpad_up','19'),('dpad_down','20'),('dpad_left','21'),('dpad_right','22'),('dpad_center','23'),('tab','61'),('space','62'),('escape','111'),('menu','82'),('search','84'),('page_up','92'),('page_down','93'),('media_play_pause','85'),('media_stop','86'),('media_next','87'),('media_previous','88'),('camera','27')]:
    c.execute('fixture',dict(kind='key',key=key))
    assert a.calls[-1] == ('fixture',['shell','input','keyevent',code])
for action in [dict(kind='key',key='26'),dict(kind='key',key=[]),dict(kind='long_press',x=12,y=24,duration=499),dict(kind='long_press',x=12.5,y=24,duration=800)]:
    before=len(a.calls)
    try: c.execute('fixture',action)
    except ControllerError: pass
    else: raise AssertionError('invalid action accepted')
    assert len(a.calls)==before
`;
 const result=spawnSync(process.env.PYTHON??'python',['-c',script],{encoding:'utf8',cwd:new URL('../controller/',import.meta.url)});
 assert.equal(result.status,0,result.stderr||String(result.error));
});
