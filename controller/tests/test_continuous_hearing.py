"""Hardware-free interface tests: no adb, Android build, capture or network."""
import base64
import copy
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge_protocol import SOURCE, validate_bridge_result

ROOT = Path(__file__).resolve().parents[2]
JAVA = ROOT / 'android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice'
SESSION = '12345678-1234-1234-1234-123456789abc'
PACKAGE = 'com.example.player'
STAMP = '2026-10-16T10:00:00Z'


def state():
    return dict(status='completed', source=SOURCE, microphoneUsed=False, rawAudioSaved=False,
                sessionId=SESSION, package=PACKAGE, uid=10001, active=True, state='running', reason='',
                leaseRemainingMs=20000, hostProcessing=False, sampleRate=16000, channels=1, encoding='pcm-s16le')


class HearingProtocolTests(unittest.TestCase):
    def test_start_proves_explicit_uid_source_and_lease(self):
        result = state()
        out = validate_bridge_result('hearing-start', result, {'package': PACKAGE, 'leaseMs': 20000, 'hostProcessing': False})
        self.assertEqual(out['sessionId'], SESSION)
        self.assertEqual(out['uid'], 10001)
        self.assertFalse(out['microphoneUsed'])
        for field, bad in [('source', 'microphone'), ('uid', -1), ('package', 'com.other.player'), ('rawAudioSaved', True), ('leaseRemainingMs', 30001)]:
            broken = copy.deepcopy(result); broken[field] = bad
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_bridge_result('hearing-start', broken, {'package': PACKAGE, 'leaseMs': 20000, 'hostProcessing': False})


    def test_pcm_requires_two_explicit_opt_ins_and_checks_real_signal_evidence(self):
        data = b'\x01\x00' * 16000
        chunk = dict(seq=1, uid=10001, package=PACKAGE, bytes=32000, base64=base64.b64encode(data).decode(),
                     startSample=0, endSample=16000, startedAt=STAMP, finishedAt=STAMP, rms=1/32768, peak=1, nonzeroSamples=16000,
                     mediaVolumeIndexAtStart=0, mediaVolumeIndexAtEnd=0, mediaMutedAtStart=True, mediaMutedAtEnd=True)
        result = state(); result.update(hostProcessing=True, events=[], nextSeq=0, oldestSeq=1, lastSeq=0, gap=False,
                                        chunks=[chunk], nextChunkSeq=1, oldestChunkSeq=1, lastChunkSeq=1, chunkGap=False)
        request = dict(sessionId=SESSION, after=0, limit=50, hostProcessing=True, chunkAfter=0, chunkLimit=8)
        out = validate_bridge_result('hearing-poll', result, request)
        self.assertEqual(out['chunks'][0]['bytes'], 32000)
        self.assertTrue(out['chunks'][0]['zeroVolumeAtStart'])
        for field, bad in [('uid', 10002), ('rms', .8), ('endSample', 2), ('bytes', 32001), ('nonzeroSamples', 0), ('seq', 2)]:
            broken = copy.deepcopy(result); broken['chunks'][0][field] = bad
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_bridge_result('hearing-poll', broken, request)
        for field in ('hostProcessing', 'active'):
            broken = copy.deepcopy(result); broken[field] = False
            if field == 'active': broken.update(state='stopped', reason='paused', leaseRemainingMs=0)
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_bridge_result('hearing-poll', broken, request)
        with self.assertRaises(ValueError): validate_bridge_result('hearing-poll', result, {**request, 'hostProcessing': False})
        with self.assertRaises(ValueError): validate_bridge_result('hearing-poll', result, {**request, 'sessionId': 'a'*36})

    def test_max_pcm_poll_response_fits_one_megabyte_transport(self):
        chunk = dict(seq=1, uid=10001, package=PACKAGE, bytes=32000, base64=base64.b64encode(b'\0'*32000).decode(),
                     startSample=0, endSample=16000, startedAt=STAMP, finishedAt=STAMP, rms=0, peak=0, nonzeroSamples=0,
                     mediaVolumeIndexAtStart=0, mediaVolumeIndexAtEnd=0, mediaMutedAtStart=True, mediaMutedAtEnd=True)
        chunks = [{**chunk, 'seq': i+1, 'startSample': i*16000, 'endSample': (i+1)*16000} for i in range(8)]
        events = [dict(seq=i+1, kind='final', text='\x01'*163, startMs=i, endMs=i+1, startedAt=STAMP, finishedAt=STAMP) for i in range(100)]
        result = state(); result.update(hostProcessing=True, events=events, nextSeq=100, oldestSeq=1, lastSeq=100, gap=False,
                                        chunks=chunks, nextChunkSeq=8, oldestChunkSeq=1, lastChunkSeq=8, chunkGap=False)
        request = dict(sessionId=SESSION, limit=100, hostProcessing=True, chunkLimit=8)
        validate_bridge_result('hearing-poll', result, request)
        encoded = base64.urlsafe_b64encode(json.dumps(result, ensure_ascii=True).encode())
        self.assertLess(len(encoded), 1024*1024)

    def test_denied_start_keeps_explicit_stopped_reason_without_fake_session(self):
        result = dict(status='projection_permission_required', source=SOURCE, microphoneUsed=False, rawAudioSaved=False,
                      state='stopped', active=False, reason='projection_permission_required')
        out = validate_bridge_result('hearing-start', result, {'package': PACKAGE})
        self.assertEqual(out['state'], 'stopped')
        self.assertEqual(out['reason'], 'projection_permission_required')
        self.assertNotIn('sessionId', out)

    def test_missing_chunk_or_text_sequences_cannot_hide_gap(self):
        result = state(); result.update(events=[dict(seq=3, kind='final', text='hello', startMs=0, endMs=10, startedAt=STAMP, finishedAt=STAMP)],
                                        nextSeq=3, oldestSeq=3, lastSeq=3, gap=False, chunks=[], nextChunkSeq=0, chunkGap=False)
        request = dict(sessionId=SESSION, after=0, limit=50)
        with self.assertRaises(ValueError): validate_bridge_result('hearing-poll', result, request)
        result['gap'] = True
        self.assertTrue(validate_bridge_result('hearing-poll', result, request)['gap'])


class HearingDispatchTests(unittest.TestCase):
    def test_dispatch_is_explicit_async_and_poll_does_not_start_or_renew(self):
        from continuous_hearing import dispatch_hearing
        controller = Mock(); controller._device_bridge.return_value = state()
        out = dispatch_hearing(controller, 'hearing-start', dict(serial='FIXTURE', package=PACKAGE))
        self.assertEqual(out['sessionId'], SESSION)
        controller._device_bridge.assert_called_once_with('FIXTURE', 'hearing_start', {'package': PACKAGE, 'leaseMs': 20000, 'hostProcessing': False}, 8)
        controller._allowed_foreground.assert_not_called()
        controller.require_unlocked.assert_called_once_with('FIXTURE')
        controller.reset_mock()
        poll = state(); poll.update(events=[], nextSeq=0, oldestSeq=1, lastSeq=0, gap=False, chunks=[], nextChunkSeq=0, chunkGap=False)
        controller._device_bridge.return_value = poll
        dispatch_hearing(controller, 'hearing-poll', dict(serial='FIXTURE', sessionId=SESSION))
        controller._device_bridge.assert_called_once_with('FIXTURE', 'hearing_poll', dict(sessionId=SESSION, after=0, limit=50, hostProcessing=False, chunkAfter=0, chunkLimit=8), 8)
        controller.require_unlocked.assert_not_called()

    def test_invalid_inputs_have_no_device_side_effects(self):
        from continuous_hearing import dispatch_hearing
        from android_controller import ControllerError
        for method, params in [('hearing-start', {}), ('hearing-start', {'package': PACKAGE, 'leaseMs': 30001}), ('hearing-start', {'package': PACKAGE, 'hostProcessing': 1}), ('hearing-poll', {'sessionId': SESSION, 'after': True}), ('hearing-stop', {'sessionId': 'old'})]:
            controller = Mock()
            with self.subTest(method=method, params=params), self.assertRaises(ControllerError):
                dispatch_hearing(controller, method, {'serial': 'FIXTURE', **params})
            controller.ensure.assert_not_called(); controller._device_bridge.assert_not_called()


class ContinuousSessionJavaTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('java') and shutil.which('javac'), 'JDK unavailable')
    def test_real_session_lease_generation_cursor_and_memory_seam(self):
        service = (JAVA / 'PlaybackCaptureService.java').read_text(encoding='utf-8')
        seam = service[service.index('    interface DeadlineScheduler'):service.index('    private Runnable scheduleRecordDeadline')]
        harness = r'''
package com.dsh.phonelife.voice;
import java.util.*;
import java.time.Instant;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
public final class HearingHarness {
RECORDING_SEAM
  static void check(boolean value,String why) { if(!value) throw new AssertionError(why); }
  static final class Clock implements ContinuousHearingSession.Clock { volatile long now; public long now(){ return now; } }
  static final class Timer implements ContinuousHearingSession.Scheduler {
    Runnable next; public Runnable schedule(Runnable task,int delay) { next=task; return () -> {}; }
  }
  public static void main(String[] args) throws Exception {
    Clock clock=new Clock();Timer timer=new Timer();int[] stops={0};
    ContinuousHearingSession session=new ContinuousHearingSession("com.example.player",10001,20000,false,clock,timer);
    check(session.bindHardware(() -> stops[0]++),"bind active hardware");
    check(session.publish("final","first",0,1000),"natural final accepted");
    check(session.poll(0,10).items.size()==1,"poll reads existing events");
    clock.now=19000;check(session.renew(20000),"renew lease");
    clock.now=20001;timer.next.run();check(session.active(),"renewed lease not old deadline");
    clock.now=39001;timer.next.run();check(!session.active() && stops[0]==1,"independent timer stops hardware");
    check(!session.publish("final","stale",1000,2000),"late native callback rejected");
    check(session.poll(0,10).items.isEmpty(),"expired session clears private text");
    check(!session.renew(20000),"lease cannot resurrect generation");
    check(!session.bindHardware(() -> stops[0]++),"stale late hardware stopped immediately");
    check(stops[0]==2,"late bind cleanup executed");
    ContinuousHearingSession bounded=new ContinuousHearingSession("com.example.player",10001,30000,true,clock,new Timer());
    for(int i=0;i<300;i++) bounded.publish("final","segment"+i,i*100,i*100+100);
    ContinuousHearingSession.Page page=bounded.poll(0,100);
    check(page.gap && page.items.size()==100 && page.oldestSeq>1,"bounded text queue explicit gap");
    byte[] pcm=new byte[3200];pcm[0]=1;
    for(int i=0;i<130;i++) bounded.pcm(pcm,3200,i*1600L,0,true,0,true);
    ContinuousHearingSession.ChunkPage chunks=bounded.chunks(0,8);
    check(chunks.gap && chunks.items.size()==8 && chunks.oldestSeq>1,"bounded memory chunk gap");
    check(chunks.items.get(0).data.length==32000 && chunks.lastSeq==13,"one-second coalescing sustains 2s polling throughput");
    check(chunks.items.get(0).data[0]==1,"PCM copied before caller zeroes reusable buffer");
    Arrays.fill(pcm,(byte)0);bounded.stop("paused");
    check(chunks.items.get(0).data[0]==0,"stop zeroizes outstanding memory chunks");
    check(bounded.chunks(0,8).items.isEmpty(),"stop clears PCM");
    ContinuousHearingSession local=new ContinuousHearingSession("com.example.player",10001,20000,false,clock,new Timer());
    local.pcm(new byte[3200],3200,0,0,false,0,false);
    check(local.chunks(0,8).items.isEmpty(),"no host request means no PCM retention");
    Clock rollingClock=new Clock();ContinuousHearingSession rolling=new ContinuousHearingSession("com.example.player",10001,30000,false,rollingClock,new Timer());
    rolling.publish("final","old context",0,100);
    for(int i=0;i<5;i++){rollingClock.now+=25000;rolling.renew(30000);}
    check(rolling.poll(0,10).items.isEmpty(),"rolling context expires at two minutes");
    check(rolling.poll(999,10).gap,"cursor ahead explicit gap");
    Clock decodeClock=new Clock();ContinuousHearingSession decode=new ContinuousHearingSession("com.example.player",10001,30000,false,decodeClock,new Timer());
    for(int i=0;i<25;i++)decode.offerDecode(new byte[3200],3200,i*100,i*100+100);
    check(decode.poll(0,50).items.stream().anyMatch(e -> e.kind.equals("gap")),"slow Vosk backpressure is explicit");
    try {
      ContinuousHearingSession.AudioFrame frame=decode.takeDecode();
      check(frame.startMs==500,"decoder queue is bounded to two seconds");
      frame.erase();decode.stop("paused");
      check(decode.takeDecode()==null,"stop wakes decoder and clears backlog");
    } catch(InterruptedException e){throw new AssertionError(e);}
    Clock blockedClock=new Clock();Timer blockedTimer=new Timer();int[] hardwareStops={0};
    ContinuousHearingSession blocked=new ContinuousHearingSession("com.example.player",10001,1000,false,blockedClock,blockedTimer);
    blocked.bindHardware(() -> hardwareStops[0]++);
    CountDownLatch nativeEntered=new CountDownLatch(1),nativeReturn=new CountDownLatch(1);
    Thread nativeWorker=new Thread(() -> {nativeEntered.countDown();try{nativeReturn.await();blocked.publish("final","stale JNI",0,100);}catch(InterruptedException e){throw new RuntimeException(e);}});
    nativeWorker.setDaemon(true);nativeWorker.start();nativeEntered.await();
    blockedClock.now=999;blocked.poll(0,10);blockedClock.now=1001;blockedTimer.next.run();
    check(hardwareStops[0]==1&&!blocked.active()&&nativeWorker.isAlive(),"poll does not renew; watchdog independent of blocked JNI");
    nativeReturn.countDown();nativeWorker.join(1000);check(blocked.poll(0,10).items.isEmpty(),"late native return cannot leak old generation");
    for(boolean expire:new boolean[]{false,true}) {
      Clock startClock=new Clock();Timer startTimer=new Timer();int[] startStops={0};
      ContinuousHearingSession starting=new ContinuousHearingSession("com.example.player",10001,1000,false,startClock,startTimer);
      starting.bindHardware(() -> startStops[0]++);
      CountDownLatch startEntered=new CountDownLatch(1),startReturn=new CountDownLatch(1);
      AtomicBoolean accepted=new AtomicBoolean(true);
      Thread starter=new Thread(() -> accepted.set(starting.startHardware(() -> {
        startEntered.countDown();try{startReturn.await();}catch(InterruptedException e){throw new RuntimeException(e);}
      })));
      starter.setDaemon(true);starter.start();check(startEntered.await(1,TimeUnit.SECONDS),"native start entered");
      Thread stop=new Thread(() -> {if(expire){startClock.now=1001;startTimer.next.run();}else starting.stop("requested");});
      stop.setDaemon(true);stop.start();
      try {
        stop.join(1000);check(!stop.isAlive(),"stop/expiry returns while native start is blocked");
        check(!starting.active() && starting.state().equals("stopped") && startStops[0]==1,"blocked startup is invalidated and hardware cleanup requested");
      } finally {startReturn.countDown();starter.join(1000);stop.join(1000);}
      check(!starter.isAlive() && !accepted.get(),"late start success rejected");
      check(!starting.active() && !starting.renew(1000) && !starting.publish("final","late start",0,100),"late start cannot revive or publish");
      check(starting.reason().equals(expire?"lease_expired":"requested"),"first stop reason preserved");
    }
    for(boolean expire:new boolean[]{false,true}) {
      Clock startClock=new Clock();Timer startTimer=new Timer();
      ContinuousHearingSession starting=new ContinuousHearingSession("com.example.player",10001,1000,false,startClock,startTimer);
      AtomicBoolean recording=new AtomicBoolean(),released=new AtomicBoolean(),accepted=new AtomicBoolean(true);
      RecordingWindow window=new RecordingWindow(() -> recording.set(false),() -> {released.set(true);recording.set(false);});
      starting.bindHardware(window::close);
      CountDownLatch entered=new CountDownLatch(1),finish=new CountDownLatch(1);
      Thread starter=new Thread(() -> accepted.set(starting.startHardware(() -> window.startLeased(() -> {
        entered.countDown();try{finish.await();}catch(InterruptedException e){throw new RuntimeException(e);}recording.set(true);
      }))));
      starter.setDaemon(true);starter.start();check(entered.await(1,TimeUnit.SECONDS),"window native start entered");
      Thread stop=new Thread(() -> {if(expire){startClock.now=1001;startTimer.next.run();}else starting.stop("projection_revoked");});
      stop.setDaemon(true);stop.start();
      try {
        stop.join(1000);check(!stop.isAlive(),"window must not serialize stop behind native startup");
        check(!starting.active(),"window-backed generation stopped promptly");
        check(!released.get(),"release deferred until native start has returned");
      } finally {finish.countDown();starter.join(1000);stop.join(1000);}
      check(!starter.isAlive() && !accepted.get(),"late window start rejected");
      check(released.get() && !recording.get(),"late native start stopped and released before returning");
      window.close();check(!starting.active(),"repeated window cleanup cannot revive generation");
    }
    {
      Clock closeClock=new Clock();Timer closeTimer=new Timer();
      ContinuousHearingSession closing=new ContinuousHearingSession("com.example.player",10001,1000,false,closeClock,closeTimer);
      CountDownLatch stopEntered=new CountDownLatch(1),stopReturn=new CountDownLatch(1);
      AtomicBoolean released=new AtomicBoolean();
      RecordingWindow window=new RecordingWindow(() -> {
        stopEntered.countDown();try{stopReturn.await();}catch(InterruptedException e){throw new RuntimeException(e);}
      },() -> released.set(true));
      closing.bindHardware(window::closeLeased);check(closing.startHardware(() -> window.startLeased(() -> {})),"cleanup fixture running");
      Thread stop=new Thread(() -> {closeClock.now=1001;closeTimer.next.run();});
      stop.setDaemon(true);stop.start();
      try {
        check(stopEntered.await(1,TimeUnit.SECONDS),"native stop attempted");
        stop.join(1000);check(!stop.isAlive(),"native stop cannot stall lease watchdog or RPC");
        check(!closing.active() && closing.state().equals("stopped"),"stopped state readable while native cleanup blocks");
      } finally {stopReturn.countDown();stop.join(1000);window.close();}
      check(released.get(),"cleanup completes before owner can release capture gate");
    }
    Clock guardClock=new Clock();Timer guardTimer=new Timer();ContinuousHearingSession guarded=new ContinuousHearingSession("com.example.player",10001,20000,false,guardClock,guardTimer);
    guarded.guard(() -> "uid_changed");guardTimer.next.run();check(!guarded.active()&&guarded.reason().equals("uid_changed"),"safety guard invalidates generation");
    Clock throughputClock=new Clock();ContinuousHearingSession throughput=new ContinuousHearingSession("com.example.player",10001,30000,true,throughputClock,new Timer());
    long consumed=0;
    for(int i=0;i<1000;i++) {
      throughputClock.now=i*100;throughput.renew(30000);throughput.pcm(new byte[3200],3200,i*1600L,0,false,0,false);
      if(i%20==19){ContinuousHearingSession.ChunkPage batch=throughput.chunks(consumed,8);check(!batch.gap&&batch.items.size()==2,"2-second poll stays current continuously");consumed=batch.nextSeq;}
    }
    check(consumed==100,"100 seconds continuous PCM with no manufactured short recordings");
    System.out.println("continuous-session checks passed");
  }
}
'''.replace('RECORDING_SEAM', seam)
        with tempfile.TemporaryDirectory(prefix='hearing-java-') as folder:
            target = Path(folder)
            source = target / 'HearingHarness.java'; source.write_text(harness, encoding='utf-8')
            compiled = subprocess.run([shutil.which('javac'), '--release', '11', '-encoding', 'UTF-8', '-d', str(target), str(JAVA / 'ContinuousHearingSession.java'), str(source)], capture_output=True, text=True, timeout=20)
            self.assertEqual(compiled.returncode, 0, compiled.stderr)
            run = subprocess.run([shutil.which('java'), '-cp', str(target), 'com.dsh.phonelife.voice.HearingHarness'], capture_output=True, text=True, timeout=10)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertIn('continuous-session checks passed', run.stdout)


if __name__ == '__main__': unittest.main()
