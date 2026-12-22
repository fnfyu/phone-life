import test from 'node:test';
import assert from 'node:assert/strict';
import {activityEvents,activityTitle,activityDescription} from '../src/activity-events.js';

test('historical acknowledged observation errors retain their evidence without reporting a failed action twice',()=>{
 const rows=[{kind:'action-error',data:{event:42,commandAcknowledged:true,commandFailed:false,error:'Window changed during capture; image discarded'}},{kind:'action-verification-deferred',data:{event:42,commandAcknowledged:true}},{kind:'runtime-control',data:{mode:'paused'}}],original=JSON.stringify(rows);
 const visible=activityEvents(rows);assert.equal(visible.length,2);assert.equal(activityTitle(visible[0]),'动作后观察中断');assert.match(activityDescription(visible[0]),/设备命令已返回.*Window changed/);assert.equal(JSON.stringify(rows),original);
});
test('new observation interruptions, human pauses and actual dispatch errors remain distinct',()=>{
 const deferred={kind:'action-verification-deferred',data:{event:7,commandAcknowledged:true,error:'SCREEN_CHANGED',phase:'post-observation'}},paused={kind:'action-interrupted',data:{event:8,commandAcknowledged:false,error:'设备操作取消',phase:'dispatch'}},failure={kind:'action-error',data:{event:9,commandAcknowledged:false,error:'ADB_FAILED',phase:'dispatch'}};
 assert.equal(activityEvents([deferred,paused,failure]).length,3);assert.equal(activityTitle(deferred),'动作后观察中断');assert.equal(activityTitle(paused),'行动已中断');assert.equal(activityTitle(failure),'行动遇到问题');assert.equal(activityDescription(failure),'ADB_FAILED');assert.doesNotMatch(activityDescription(paused),/命令已返回/);
});
