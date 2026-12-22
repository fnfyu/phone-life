package com.dsh.phonelife.voice;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Production UI proof/ledger seam. Android runs execute on MAIN; submit/cancel/timeout are thread safe.
 * No forgotten attempted ids: capacity fails closed until service process/session replacement.
 */
public final class UiActionSession {
    public interface Clock { long now(); }
    public interface Port {
        State state();
        Node refresh(String ref);
        boolean click(String ref);
        void release(String ref);
    }
    public static final class Window {
        public final int id,type,layer; public final int[] bounds;
        public final String packageName; public final boolean active,focused;
        public Window(int id,int type,int layer,int[] bounds,String pkg,boolean active,boolean focused) {
            this.id=id;this.type=type;this.layer=layer;this.bounds=bounds.clone();packageName=pkg;this.active=active;this.focused=focused;
        }
        String key(){return id+":"+type+":"+layer+":"+Arrays.toString(bounds)+":"+packageName+":"+active+":"+focused;}
    }
    public static final class State {
        public final String session,packageName; public final long generation;
        public final int displayId,width,height,rotation,activeWindowId; public final boolean unlocked;
        public final List<Window> windows;
        public State(String session,long generation,String pkg,int displayId,int width,int height,int rotation,int activeWindowId,boolean unlocked,List<Window> windows) {
            this.session=session;this.generation=generation;packageName=pkg;this.displayId=displayId;this.width=width;this.height=height;
            this.rotation=rotation;this.activeWindowId=activeWindowId;this.unlocked=unlocked;this.windows=new ArrayList<>(windows);
        }
        public String fingerprint(){StringBuilder s=new StringBuilder();for(Window w:windows)s.append(w.key()).append(';');return s.toString();}
        boolean same(State s){return s!=null && session.equals(s.session) && generation==s.generation && packageName.equals(s.packageName)
            && displayId==s.displayId && width==s.width && height==s.height && rotation==s.rotation && activeWindowId==s.activeWindowId
            && unlocked==s.unlocked && fingerprint().equals(s.fingerprint());}
        boolean permits(Node n) {
            if(!unlocked || !packageName.equals(n.packageName) || activeWindowId!=n.windowId || !n.visible || !n.enabled || !n.clickable || n.password
                || n.bounds[0]<0 || n.bounds[1]<0 || n.bounds[2]>width || n.bounds[3]>height || n.bounds[2]<=n.bounds[0] || n.bounds[3]<=n.bounds[1])return false;
            Window target=null;
            for(Window w:windows)if(w.id==n.windowId)target=w;
            if(target==null || !target.active || !target.packageName.equals(n.packageName) || !contains(target.bounds,n.bounds))return false;
            int x=(n.bounds[0]+n.bounds[2])/2,y=(n.bounds[1]+n.bounds[3])/2;
            for(Window w:windows)if(w.id!=target.id && w.layer>=target.layer && intersects(w.bounds,n.bounds)){
                // Non-focus system edge strips intercept only the edge, unlike dialogs/IME.
                // They are exempt only when the actual center remains uncovered.
                boolean pointCovered=x>=w.bounds[0] && x<w.bounds[2] && y>=w.bounds[1] && y<w.bounds[3];
                if(!edgeSystemWindow(w.type,w.active,w.focused,w.bounds,width,height) || pointCovered)return false;
            }
            return true;
        }
    }
    public static final class Node {
        public final String packageName,resourceId,className,text,description; public final int[] bounds;
        public final int windowId; public final boolean visible,enabled,clickable,password;
        public Node(String pkg,String resourceId,String className,String text,String description,int[] bounds,int windowId,boolean visible,boolean enabled,boolean clickable,boolean password) {
            packageName=pkg;this.resourceId=resourceId;this.className=className;this.text=text;this.description=description;this.bounds=bounds.clone();
            this.windowId=windowId;this.visible=visible;this.enabled=enabled;this.clickable=clickable;this.password=password;
        }
        boolean same(Node n){return n!=null && windowId==n.windowId && visible==n.visible && enabled==n.enabled && clickable==n.clickable && password==n.password
            && Objects.equals(packageName,n.packageName) && Objects.equals(resourceId,n.resourceId) && Objects.equals(className,n.className)
            && Objects.equals(text,n.text) && Objects.equals(description,n.description) && Arrays.equals(bounds,n.bounds);}
    }
    public static final class Click {
        public final String requestId,observationId,snapshotId,session,nodeRef,packageName;
        public final long generation,maxAgeMs,deadline; public final int windowId,displayId,width,height,rotation;
        public Click(String requestId,String observationId,String snapshotId,String session,long generation,String nodeRef,String pkg,
                     int windowId,int displayId,int width,int height,int rotation,long maxAgeMs,long deadline) {
            this.requestId=requestId;this.observationId=observationId;this.snapshotId=snapshotId;this.session=session;this.generation=generation;
            this.nodeRef=nodeRef;packageName=pkg;this.windowId=windowId;this.displayId=displayId;this.width=width;this.height=height;this.rotation=rotation;
            this.maxAgeMs=maxAgeMs;this.deadline=deadline;
        }
        String key(){StringBuilder out=new StringBuilder();for(String value:Arrays.asList(observationId,snapshotId,session,nodeRef,packageName))out.append(value.length()).append(':').append(value);return out+":"+generation+":"+windowId+":"+displayId+":"+width+":"+height+":"+rotation+":"+maxAgeMs+":"+deadline;}
    }
    public static final class Reply {
        public final String status,stage; public final boolean attempted,acknowledged,verified=false; public final Boolean dispatched;
        Reply(String status,String stage,boolean attempted,boolean ack,Boolean dispatched){this.status=status;this.stage=stage;this.attempted=attempted;acknowledged=ack;this.dispatched=dispatched;}
    }
    public static Reply refusal(String reason){return new Reply(reason,"not-dispatched",false,false,false);}
    public static Reply unknown(){return new Reply("outcome-unknown","outcome-unverified",true,false,null);}
    public static final class Ticket {
        public final long deadline;
        private boolean attempted; private Reply reply; private final CountDownLatch done=new CountDownLatch(1);
        public Ticket(long deadline){this.deadline=deadline;}
        public synchronized boolean stopped(long now){return reply!=null || now>=deadline;}
        public synchronized boolean begin(long now){if(stopped(now))return false;attempted=true;return true;}
        public synchronized Reply finish(Reply value){if(reply==null){reply=value;done.countDown();}return reply;}
        public synchronized Reply timeout(){return finish(attempted?unknown():refusal("deadline-expired"));}
        public synchronized Reply cancel(){return finish(attempted?unknown():refusal("cancelled"));}
        public synchronized Reply result(){return reply;}
        public synchronized boolean attempted(){return attempted;}
        public boolean await(long ms)throws InterruptedException{return done.await(Math.max(0,ms),TimeUnit.MILLISECONDS);}
    }
    /** One gate shared by node click, legacy gesture, text and send. Async gesture owns it until callback. */
    public static final class MutationGate {
        private Object owner;
        public synchronized boolean acquire(Object value){if(owner!=null)return false;owner=value;return true;}
        public synchronized void release(Object value){if(owner==value)owner=null;}
    }
    private static final class Proof {
        final String observation,snapshot;final State state;final Node node;final long created;
        Proof(String observation,String snapshot,State state,Node node,long created){this.observation=observation;this.snapshot=snapshot;this.state=state;this.node=node;this.created=created;}
    }
    private static final class Request {final String key;final Ticket ticket;Request(String key,Ticket ticket){this.key=key;this.ticket=ticket;}}
    private final Port port;private final Clock clock;private final MutationGate gate;
    private final Map<String,Proof> proofs=new LinkedHashMap<>();
    private final Map<String,Request> requests=new LinkedHashMap<>();
    public UiActionSession(Port port,Clock clock,MutationGate gate){this.port=port;this.clock=clock;this.gate=gate;}
    /** MAIN only. Retained Android copies are released on replacement, expiry and lifecycle invalidation. */
    public void retain(String ref,String observation,String snapshot,State state,Node node,long created){
        prune();if(proofs.size()>=600)remove(proofs.keySet().iterator().next());proofs.put(ref,new Proof(observation,snapshot,state,node,created));
    }
    public void clear(){for(String ref:new ArrayList<>(proofs.keySet()))remove(ref);}
    private void remove(String ref){proofs.remove(ref);port.release(ref);}
    private void prune(){for(Map.Entry<String,Proof> e:new ArrayList<>(proofs.entrySet()))if(clock.now()-e.getValue().created>=15000)remove(e.getKey());}
    public synchronized Ticket submit(Click request) {
        Request previous=requests.get(request.requestId);
        if(previous!=null){if(previous.key==null || previous.key.equals(request.key()))return previous.ticket;Ticket conflict=new Ticket(request.deadline);conflict.finish(refusal("request-conflict"));return conflict;}
        Ticket ticket=new Ticket(request.deadline==0?clock.now()+5000:request.deadline);
        if(requests.size()>=256){ticket.finish(refusal("ledger-full"));return ticket;}
        requests.put(request.requestId,new Request(request.key(),ticket));return ticket;
    }
    public synchronized Reply cancel(String id){
        Request request=requests.get(id);
        if(request!=null)return request.ticket.cancel();
        if(requests.size()>=256)return refusal("ledger-full");
        Ticket ticket=new Ticket(0);Reply cancelled=ticket.cancel();
        // A null key is a cancellation tombstone covering every later payload for this id.
        requests.put(id,new Request(null,ticket));return cancelled;
    }
    public Reply execute(Click request,Ticket ticket) {
        if(ticket.result()!=null)return ticket.result();
        if(ticket.stopped(clock.now()))return ticket.timeout();
        if(!gate.acquire(ticket))return ticket.finish(refusal("busy"));
        try {
            prune();Proof proof=proofs.get(request.nodeRef);State current=port.state();
            if(proof==null || !proof.observation.equals(request.observationId) || !proof.snapshot.equals(request.snapshotId)
                || !proof.state.session.equals(request.session) || proof.state.generation!=request.generation
                || !proof.state.same(current) || !current.packageName.equals(request.packageName) || request.windowId!=proof.node.windowId
                || current.displayId!=request.displayId || current.width!=request.width || current.height!=request.height || current.rotation!=request.rotation
                || request.maxAgeMs<=0 || clock.now()-proof.created>=Math.min(15000,request.maxAgeMs))return ticket.finish(refusal("stale-proof"));
            Node refreshed=port.refresh(request.nodeRef);
            if(!proof.node.same(refreshed) || !current.permits(refreshed) || !current.same(port.state())
                || clock.now()-proof.created>=Math.min(15000,request.maxAgeMs))return ticket.finish(refusal("target-changed-or-occluded"));
            if(!ticket.begin(clock.now()))return ticket.timeout();
            boolean ack;
            try{ack=port.click(request.nodeRef);}catch(RuntimeException unknown){return ticket.finish(unknown());}
            if(ticket.stopped(clock.now()))return ticket.timeout();
            return ticket.finish(ack?new Reply("acknowledged","command-acknowledged",true,true,true):unknown());
        } catch(RuntimeException unavailable){return ticket.finish(ticket.attempted()?unknown():refusal("target-unavailable"));}
        finally{if(ticket.attempted())clear();gate.release(ticket);}
    }
    public static boolean edgeSystemWindow(int type,boolean active,boolean focused,int[] b,int width,int height){
        if(type!=3 || active || focused || b==null || b.length!=4 || b[0]<0 || b[1]<0 || b[2]>width || b[3]>height || b[2]<=b[0] || b[3]<=b[1])return false;
        int w=b[2]-b[0],h=b[3]-b[1];
        return (b[0]==0 || b[2]==width) && w<=Math.max(16,width/10)
            || (b[1]==0 || b[3]==height) && h<=Math.max(16,height/10);
    }
    private static boolean intersects(int[] a,int[] b){return a[0]<b[2] && b[0]<a[2] && a[1]<b[3] && b[1]<a[3];}
    private static boolean contains(int[] a,int[] b){return a[0]<=b[0] && a[1]<=b[1] && a[2]>=b[2] && a[3]>=b[3];}
}
