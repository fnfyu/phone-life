package com.dsh.phonelife.voice;

import java.util.Arrays;
import java.util.Collections;

/** Standalone production-port contract tests; also runnable with Gradle uiLedgerTest. */
public final class UiActionSessionTest {
    static void check(boolean value,String why) { if(!value)throw new AssertionError(why); }
    static final class Fake implements UiActionSession.Port {
        long now=100; int clicks,releases; boolean ack=true,fail; Runnable during=()->{},onRefresh=()->{};
        UiActionSession.State state=UiActionSessionTest.state("session",1,0,false);
        UiActionSession.Node node=new UiActionSession.Node("pkg","id","Button","Send","",new int[]{10,20,90,80},7,true,true,true,false);
        public UiActionSession.State state(){return state;}
        public UiActionSession.Node refresh(String ref){onRefresh.run();return node;}
        public boolean click(String ref){clicks++;during.run();if(fail)throw new IllegalStateException();return ack;}
        public void release(String ref){releases++;}
    }
    static UiActionSession.State state(String session,long generation,int rotation,boolean covered) {
        UiActionSession.Window main=new UiActionSession.Window(7,1,0,new int[]{0,0,100,200},"pkg",true,true);
        return new UiActionSession.State(session,generation,"pkg",0,100,200,rotation,7,true,
            covered?Arrays.asList(main,new UiActionSession.Window(8,2,2,new int[]{0,0,100,100},"overlay",false,true)):Collections.singletonList(main));
    }
    static UiActionSession.Click request(String id) {
        return new UiActionSession.Click(id,"obs","snap","session",1,"ref","pkg",7,0,100,200,0,1000,1000);
    }
    static UiActionSession setup(Fake port,UiActionSession.MutationGate gate) {
        UiActionSession session=new UiActionSession(port,()->port.now,gate);
        session.retain("ref","obs","snap",port.state,port.node,port.now);
        return session;
    }
    static void refused(UiActionSession.Reply value,Fake port,String why) {
        check(!value.attempted && Boolean.FALSE.equals(value.dispatched) && !value.acknowledged && !value.verified
            && "not-dispatched".equals(value.stage) && port.clicks==0,why);
    }
    static void cancelBeforeSubmit() {
        Fake port=new Fake();UiActionSession s=setup(port,new UiActionSession.MutationGate());
        UiActionSession.Click req=request("cancel-before-submit");
        UiActionSession.Reply cancelled=s.cancel(req.requestId);
        UiActionSession.Ticket ticket=s.submit(req);
        UiActionSession.Reply reply=s.execute(req,ticket);
        refused(reply,port,"cancel arriving before submit prevents native dispatch");
        check("cancelled".equals(reply.status) && reply==cancelled,"late submit preserves exact no-attempt cancellation receipt");
        check(s.cancel(req.requestId)==cancelled && s.submit(req)==ticket,"repeated cancel/submit preserve tombstone");
        UiActionSession.Click altered=new UiActionSession.Click(req.requestId,"other-obs","other-snap","other-session",2,
            "other-ref","other-pkg",8,1,200,400,1,0,0);
        check(s.submit(altered)==ticket && s.execute(altered,s.submit(altered))==cancelled && port.clicks==0,
            "cancelled id blocks changed payload without conflict or native dispatch");
    }
    static void requestBinding() {
        for(int change=0;change<13;change++) {
            Fake port=new Fake();UiActionSession s=setup(port,new UiActionSession.MutationGate());
            UiActionSession.Click valid=request("binding-"+change);
            UiActionSession.Click altered=new UiActionSession.Click(valid.requestId,change==0?"other":valid.observationId,
                change==1?"other":valid.snapshotId,change==2?"other":valid.session,change==3?2:valid.generation,
                change==4?"other":valid.nodeRef,change==5?"other":valid.packageName,change==6?8:valid.windowId,
                change==7?1:valid.displayId,change==8?101:valid.width,change==9?201:valid.height,
                change==10?1:valid.rotation,change==11?0:valid.maxAgeMs,change==12?100:valid.deadline);
            refused(s.execute(altered,s.submit(altered)),port,"each independent request proof binding "+change);
        }
    }
    static void nodeSafety() {
        for(int change=0;change<10;change++) {
            Fake port=new Fake();
            int[] bounds=change==4?new int[]{-1,20,90,80}:change==5?new int[]{10,20,101,80}:
                change==6?new int[]{10,20,10,80}:change==7?new int[]{10,20,90,201}:new int[]{10,20,90,80};
            port.node=new UiActionSession.Node(change==8?"other":"pkg","id","Button","Send","",bounds,
                change==9?8:7,change!=0,change!=1,change!=2,change==3);
            UiActionSession s=setup(port,new UiActionSession.MutationGate());UiActionSession.Click req=request("unsafe-"+change);
            // Retain the already unsafe node: identity equality alone must not authorize it.
            refused(s.execute(req,s.submit(req)),port,"node visibility/enabled/clickable/password/bounds/window safety "+change);
        }
        Fake missing=new Fake();UiActionSession s=setup(missing,new UiActionSession.MutationGate());missing.node=null;
        UiActionSession.Click req=request("missing-node");refused(s.execute(req,s.submit(req)),missing,"failed refresh is not a native attempt");
    }
    static void boundedLifetimeAndLedger() {
        Fake port=new Fake();UiActionSession s=setup(port,new UiActionSession.MutationGate());
        UiActionSession.Click first=request("first-retained");UiActionSession.Ticket firstTicket=s.submit(first);
        UiActionSession.Reply ack=s.execute(first,firstTicket);
        for(int i=1;i<256;i++) {
            UiActionSession.Click req=request("capacity-"+i);
            if(i==1)check("cancelled".equals(s.cancel(req.requestId).status),"cancellation tombstone shares ledger capacity");
            check(!s.execute(req,s.submit(req)).attempted,"stale and cancelled entries still count against dedup ledger");
        }
        UiActionSession.Click extra=request("over-capacity");
        check("ledger-full".equals(s.submit(extra).result().status),"full ledger refuses, never evicts attempted request");
        check(s.submit(first)==firstTicket && s.execute(first,firstTicket)==ack && port.clicks==1,"oldest attempted id remains deduplicated");
        check(s.cancel(first.requestId)==ack,"cancel cannot downgrade completed ACK or claim reversal");
        UiActionSession.Reply full=s.cancel("unseen");
        check("ledger-full".equals(full.status) && !full.attempted && !full.acknowledged && !full.verified
            && Boolean.FALSE.equals(full.dispatched) && "not-dispatched".equals(full.stage),
            "full ledger cannot register unknown cancellation and does not claim success");
        s.retain("ref","obs","snap",port.state,port.node,port.now);
        UiActionSession.Click unseen=request("unseen");UiActionSession.Ticket blocked=s.submit(unseen);
        check("ledger-full".equals(blocked.result().status) && s.execute(unseen,blocked)==blocked.result() && port.clicks==1,
            "unknown cancellation at capacity still leaves later valid submit blocked");
        UiActionSession.Click tombstone=request("capacity-1");
        check("cancelled".equals(s.execute(tombstone,s.submit(tombstone)).status) && port.clicks==1,
            "full ledger preserves cancellation tombstones without eviction");

        Fake expiry=new Fake();UiActionSession es=setup(expiry,new UiActionSession.MutationGate());expiry.now=15100;
        es.retain("fresh","obs","snap",expiry.state,expiry.node,expiry.now);
        check(expiry.releases==1,"expired Android copy released before next retain");es.clear();es.clear();
        check(expiry.releases==2,"lifecycle clear recycles each retained copy once");

        Fake bounded=new Fake();UiActionSession bs=new UiActionSession(bounded,()->bounded.now,new UiActionSession.MutationGate());
        for(int i=0;i<601;i++)bs.retain("ref-"+i,"obs","snap",bounded.state,bounded.node,bounded.now);
        check(bounded.releases==1,"node cache is bounded at 600 actual proofs");bs.clear();
        check(bounded.releases==601,"all bounded Android copies released");

        Fake defaults=new Fake();UiActionSession ds=setup(defaults,new UiActionSession.MutationGate());
        UiActionSession.Click noDeadline=new UiActionSession.Click("default","obs","snap","session",1,"ref","pkg",7,0,100,200,0,1000,0);
        UiActionSession.Ticket dt=ds.submit(noDeadline);check(dt.deadline==5100,"default dispatch deadline bounded to five seconds");
        defaults.now=5100;refused(ds.execute(noDeadline,dt),defaults,"expired queued work never calls native API");
    }
    static void changesDuringRefresh() {
        for(int change=0;change<5;change++) {
            Fake port=new Fake();UiActionSession.MutationGate gate=new UiActionSession.MutationGate();UiActionSession s=setup(port,gate);
            UiActionSession.Click req=request("refresh-"+change);UiActionSession.Ticket ticket=s.submit(req);
            switch(change) {
                case 0:port.onRefresh=()->port.state=state("session",2,0,false);break;
                case 1:port.onRefresh=()->port.now=1000;break;
                case 2:port.onRefresh=ticket::cancel;break;
                case 3:port.onRefresh=ticket::timeout;break;
                case 4:port.onRefresh=()->{throw new IllegalStateException("refresh-failed");};break;
            }
            refused(s.execute(req,ticket),port,"refresh race/cancel/deadline/error blocks native API "+change);
            Object next=new Object();check(gate.acquire(next),"pre-dispatch refusal always releases shared gate");gate.release(next);
        }
    }
    static void edgeGestureWindows() {
        Fake p=new Fake();UiActionSession.Window app=p.state.windows.get(0);
        p.state=new UiActionSession.State("session",1,"pkg",0,100,200,0,7,true,Arrays.asList(app,
            new UiActionSession.Window(8,3,2,new int[]{0,0,15,200},"system-gestures",false,false),
            new UiActionSession.Window(9,3,3,new int[]{85,0,100,200},"system-gestures",false,false)));
        UiActionSession s=setup(p,new UiActionSession.MutationGate());UiActionSession.Click r=request("uncovered-center");
        check(s.execute(r,s.submit(r)).acknowledged && p.clicks==1,"edge gesture strips do not cover the button's actual hit point");
        Fake covered=new Fake();covered.state=state("session",1,0,true);UiActionSession blocked=setup(covered,new UiActionSession.MutationGate());
        UiActionSession.Click c=request("covered-center");refused(blocked.execute(c,blocked.submit(c)),covered,"actual covered hit point never bypassed via ACTION_CLICK");
    }
    public static void main(String[] args) {
        edgeGestureWindows();cancelBeforeSubmit();requestBinding();nodeSafety();boundedLifetimeAndLedger();changesDuringRefresh();
        Fake port=new Fake();UiActionSession session=setup(port,new UiActionSession.MutationGate());
        UiActionSession.Click req=request("one");UiActionSession.Ticket ticket=session.submit(req);
        UiActionSession.Reply reply=session.execute(req,ticket);
        check(reply.acknowledged && reply.attempted && !reply.verified && port.clicks==1,"one action only acknowledges command");
        check(session.submit(req)==ticket && session.execute(req,ticket)==reply && port.clicks==1,"duplicate returns exact receipt without second dispatch");
        UiActionSession.Click conflict=new UiActionSession.Click("one","different","snap","session",1,"ref","pkg",7,0,100,200,0,1000,1000);
        check("request-conflict".equals(session.submit(conflict).result().status),"conflicting request id refused");
        // Public proof seam rejects each independent stale/window/security reason before the native call.
        for(int scenario=0;scenario<10;scenario++) {
            Fake p=new Fake();UiActionSession s=setup(p,new UiActionSession.MutationGate());
            switch(scenario) {
                case 0:p.state=state("new-session",1,0,false);break;
                case 1:p.state=state("session",2,0,false);break;
                case 2:p.state=state("session",1,1,false);break;
                case 3:p.state=state("session",1,0,true);break;
                case 4:p.now=1200;break;
                case 5:p.node=new UiActionSession.Node("pkg","id","Button","Changed","",new int[]{10,20,90,80},7,true,true,true,false);break;
                case 6:p.node=new UiActionSession.Node("pkg","id","Button","Send","",new int[]{11,20,90,80},7,true,true,true,false);break;
                case 7:p.state=new UiActionSession.State("session",1,"other",0,100,200,0,7,true,p.state.windows);break;
                case 8:p.onRefresh=()->p.now=900;break;
                case 9:p.state=new UiActionSession.State("session",1,"pkg",0,100,200,0,7,false,p.state.windows);break;
            }
            UiActionSession.Click r=new UiActionSession.Click("negative-"+scenario,"obs","snap","session",1,"ref","pkg",7,0,100,200,0,200,1000);UiActionSession.Reply denied=s.execute(r,s.submit(r));
            check(!denied.attempted && p.clicks==0,"refuse stale/identity/bounds/occlusion/expiry/session/rotation/locked "+scenario);
        }
        Fake cancelled=new Fake();UiActionSession cs=setup(cancelled,new UiActionSession.MutationGate());
        UiActionSession.Click cr=request("cancel");UiActionSession.Ticket ct=cs.submit(cr);cs.cancel("cancel");
        check(!cs.execute(cr,ct).attempted && cancelled.clicks==0,"cancel queued work");
        Fake timeout=new Fake();UiActionSession ts=setup(timeout,new UiActionSession.MutationGate());
        UiActionSession.Click tr=request("timeout");UiActionSession.Ticket tt=ts.submit(tr);tt.timeout();
        check(!ts.execute(tr,tt).attempted && timeout.clicks==0,"provider timeout seals queued work");
        for(int scenario=0;scenario<4;scenario++) {
            Fake p=new Fake();UiActionSession s=setup(p,new UiActionSession.MutationGate());UiActionSession.Click r=request("unknown-"+scenario);UiActionSession.Ticket t=s.submit(r);
            if(scenario==0)p.ack=false;
            if(scenario==1)p.fail=true;
            if(scenario==2)p.during=t::timeout;
            if(scenario==3)p.during=()->s.cancel(r.requestId);
            UiActionSession.Reply unknown=s.execute(r,t);
            check(unknown.attempted && !unknown.acknowledged && unknown.dispatched==null,"attempt cannot be undone or reported not dispatched "+scenario);
            check(s.cancel(r.requestId)==unknown,"cancel preserves exact attempted receipt without claiming undo "+scenario);
            check(s.execute(r,s.submit(r))==unknown && p.clicks==1,"no second native call after any attempt "+scenario);
        }
        Fake busy=new Fake();UiActionSession.MutationGate gate=new UiActionSession.MutationGate();UiActionSession bs=setup(busy,gate);Object legacy=new Object();gate.acquire(legacy);
        UiActionSession.Click br=request("busy");check(!bs.execute(br,bs.submit(br)).attempted && busy.clicks==0,"legacy mutation excludes node click");
        gate.release(new Object());check(!gate.acquire(new Object()),"wrong owner cannot release ongoing gesture");gate.release(legacy);
        UiActionSession.Click after=request("after");check(bs.execute(after,bs.submit(after)).acknowledged,"gate released for next independently reviewed action");
        bs.clear();check(busy.releases==1,"retained node recycled on lifecycle invalidation");
        System.out.println("UI ledger contract checks passed");
    }
}
