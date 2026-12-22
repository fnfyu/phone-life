package com.dsh.phonelife.voice;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

/** Explicit-request-only ordinary-editor module. Android and fake ports cross this same seam.
 * Calls execute on the IME main thread; invalidate and Ticket timeout may run concurrently.
 * Proofs retain only digests, never drafts. Ledger capacity fails closed rather than forgetting
 * an attempted request. No persistence, input history, key events, selection changes or sends.
 */
public final class VerifiedInputSession {
    public static final String SOURCE = "phone-life-input-connection";
    private static final int MAX_TEXT = 4096, MAX_PROOFS = 32, MAX_REQUESTS = 128;
    private static final long TTL_MS = 5000;
    private static final Pattern PRIVATE = Pattern.compile("(?iu)(password|passwd|passcode|credential|secret|token|verification|one.?time|\\botp\\b|\\bpin\\b|\\bauth\\b|验证码|校验码|密码|口令|密钥|私钥|身份证|银行卡)");
    private static final Pattern CODE = Pattern.compile("\\s*[0-9]{4,8}\\s*");

    public interface Clock { long now(); }
    public interface Port {
        State state();
        Extract extract();
        String before(int max);
        String after(int max);
        String selectedText();
        boolean commit(String text);
    }
    public static final class State {
        final boolean selected, connected, active, unlocked;
        final String packageName, hints;
        final int inputType;
        final Object connection;
        public State(boolean selected, boolean connected, boolean active, boolean unlocked,
                     String packageName, int inputType, String hints, Object connection) {
            this.selected=selected; this.connected=connected; this.active=active; this.unlocked=unlocked;
            this.packageName=packageName; this.inputType=inputType; this.hints=hints; this.connection=connection;
        }
        boolean same(State other) {
            return other!=null && selected==other.selected && connected==other.connected && active==other.active
                && unlocked==other.unlocked && inputType==other.inputType && connection==other.connection
                && Objects.equals(packageName,other.packageName) && Objects.equals(hints,other.hints);
        }
    }
    /** Raw full extraction, including Android's offsets; completeness is checked here, not trusted. */
    public static final class Extract {
        final String text; final int offset,partialStart,partialEnd,start,end;
        public Extract(String text,int offset,int partialStart,int partialEnd,int start,int end) {
            this.text=text;this.offset=offset;this.partialStart=partialStart;this.partialEnd=partialEnd;this.start=start;this.end=end;
        }
    }
    public static final class Reply {
        public final String status, source=SOURCE;
        public String snapshotId,sessionId,packageName,draft;
        public boolean complete;
        public int selectionStart,selectionEnd;
        public final String phase;
        public final boolean inputAcknowledged,postObservationAvailable,verified,textAttempted;
        Reply(String status,String phase,boolean acknowledged,boolean observed,boolean verified,boolean attempted) {
            this.status=status;this.phase=phase;inputAcknowledged=acknowledged;postObservationAvailable=observed;
            this.verified=verified;textAttempted=attempted;
        }
    }
    /** Deadline gate shared with the provider waiter; timeout seals a result and cancels queued work. */
    public static final class Ticket {
        final long deadline;
        private boolean attempted;
        private Reply reply;
        private final CountDownLatch done=new CountDownLatch(1);
        public Ticket(long deadline) { this.deadline=deadline; }
        public synchronized boolean expired(long now) { return reply!=null || now>=deadline; }
        synchronized boolean beginAttempt(long now) {
            if(expired(now))return false;
            attempted=true;return true;
        }
        public synchronized Reply timeout() {
            if(reply==null)publish(attempted ? uncertain(false) : refusal("deadline-expired"));
            return reply;
        }
        synchronized Reply publish(Reply value) { if(reply==null){reply=value;done.countDown();}return reply; }
        synchronized Reply peek() { return reply; }
        public boolean await(long ms) throws InterruptedException { return done.await(ms,TimeUnit.MILLISECONDS); }
        public synchronized Reply result() { return reply; }
    }
    private static final class Proof {
        final State state;final long generation,created;final String digest,sessionId;
        final int start,end;
        Proof(State state,long generation,long created,Extract value,String sessionId) {
            this.state=state;this.generation=generation;this.created=created;digest=digest(value.text);
            start=value.start;end=value.end;this.sessionId=sessionId;
        }
    }
    private final Port port;
    private final Clock clock;
    private final AtomicLong generation=new AtomicLong();
    private final LinkedHashMap<String,Proof> proofs=new LinkedHashMap<>();
    private static final class Request {
        final String digest;final Ticket ticket;
        Request(String digest,Ticket ticket) { this.digest=digest;this.ticket=ticket; }
    }
    private final Map<String,Request> requests=new LinkedHashMap<>();
    private String sessionId=UUID.randomUUID().toString();
    public VerifiedInputSession(Port port,Clock clock) { this.port=port;this.clock=clock; }
    /** Lifecycle/focus callbacks invalidate evidence, without reading any editor contents. */
    public void invalidate() { generation.incrementAndGet(); }

    public Reply probe(String packageName,Ticket ticket) {
        if(ticket.expired(clock.now()))return ticket.timeout();
        State state=port.state();String refusal=eligibility(state,packageName);
        if(refusal!=null)return ticket.publish(refusal(refusal));
        long gen=generation.get();
        try {
            Extract value=read(state,gen,ticket);
            if(ticket.expired(clock.now()))return ticket.timeout();
            if(value==null)return ticket.publish(refusal("draft-unavailable"));
            if(value.text.length()>MAX_TEXT)return ticket.publish(refusal("draft-too-large"));
            if(sensitive(value.text))return ticket.publish(refusal("private-editor-refused"));
            prune();
            if(proofs.size()>=MAX_PROOFS)proofs.remove(proofs.keySet().iterator().next());
            String id=UUID.randomUUID().toString();
            // A random per-proof session label also hides the process generation from callers.
            if(proofs.isEmpty())sessionId=UUID.randomUUID().toString();
            proofs.put(id,new Proof(state,gen,clock.now(),value,sessionId));
            Reply result=refusal("ready");result.snapshotId=id;result.sessionId=sessionId;result.packageName=packageName;
            result.draft=value.text;result.complete=true;result.selectionStart=value.start;result.selectionEnd=value.end;
            return ticket.publish(result);
        } catch(RuntimeException failure) { return ticket.publish(refusal("draft-unavailable")); }
    }

    public Reply compose(String packageName,String snapshotId,String requestId,String text,Ticket ticket) {
        if(ticket.expired(clock.now()))return ticket.timeout();
        if(!uuid(requestId) || !uuid(snapshotId) || text==null || text.isEmpty() || text.length()>MAX_TEXT
            || text.getBytes(StandardCharsets.UTF_8).length>16384 || text.codePoints().anyMatch(Character::isISOControl))
            return ticket.publish(refusal("invalid-request"));
        String fingerprint=digest(packageName+"\u0000"+snapshotId+"\u0000"+text);
        Request previous=requests.get(requestId);
        if(previous!=null) {
            if(!previous.digest.equals(fingerprint))return ticket.publish(refusal("request-conflict"));
            Reply prior=previous.ticket.peek();
            return ticket.publish(prior!=null ? prior : refusal("busy"));
        }
        // No eviction: a full ledger refuses additional attempts for this process lifetime.
        if(requests.size()>=MAX_REQUESTS)return ticket.publish(refusal("busy"));
        requests.put(requestId,new Request(fingerprint,ticket));
        if(sensitive(text))return ticket.publish(refusal("private-editor-refused"));
        State state=port.state();String ineligible=eligibility(state,packageName);
        if(ineligible!=null)return ticket.publish(refusal(ineligible));
        prune();Proof proof=proofs.remove(snapshotId);
        if(proof==null || proof.generation!=generation.get() || !proof.state.same(state)
            || clock.now()-proof.created>=TTL_MS)return ticket.publish(refusal("stale-proof"));
        long gen=proof.generation;
        try {
            Extract value=read(state,gen,ticket);
            if(ticket.expired(clock.now()))return ticket.timeout();
            if(!current(state,gen,ticket))return ticket.publish(refusal("stale-proof"));
            if(value==null)return ticket.publish(refusal("draft-unavailable"));
            if(value.text.length()>MAX_TEXT)return ticket.publish(refusal("draft-too-large"));
            if(sensitive(value.text))return ticket.publish(refusal("private-editor-refused"));
            if(clock.now()-proof.created>=TTL_MS || value.start!=proof.start || value.end!=proof.end
                || !digest(value.text).equals(proof.digest))return ticket.publish(refusal("stale-proof"));
            if(value.text.equals(text))return ticket.publish(new Reply("already-present","not-dispatched",false,true,true,false));
            if(!value.text.isEmpty())return ticket.publish(refusal("draft-conflict"));
            if(!current(state,gen,ticket) || clock.now()-proof.created>=TTL_MS)return ticket.publish(refusal("stale-proof"));
            // This atomic ticket gate precedes the only mutation, sealing timeout/replay behavior.
            if(!ticket.beginAttempt(clock.now()))return ticket.timeout();
            boolean acknowledged;
            try { acknowledged=port.commit(text); }
            catch(RuntimeException unknown) { return ticket.publish(uncertain(false)); }
            if(ticket.expired(clock.now()))return ticket.timeout();
            if(!acknowledged || !current(state,gen,ticket))return ticket.publish(uncertain(acknowledged));
            Extract observed;
            try { observed=read(state,gen,ticket); }
            catch(RuntimeException inaccessible) { observed=null; }
            if(ticket.expired(clock.now()))return ticket.timeout();
            if(!current(state,gen,ticket))return ticket.publish(uncertain(true));
            if(observed!=null && observed.text.equals(text))
                return ticket.publish(new Reply("text-visible","command-acknowledged",true,true,true,true));
            return ticket.publish(new Reply("input-acknowledged","command-acknowledged",true,false,false,true));
        } catch(RuntimeException inaccessible) { return ticket.publish(refusal("draft-unavailable")); }
    }
    private static boolean uuid(String value) {
        if(value==null)return false;
        try { return UUID.fromString(value).toString().equalsIgnoreCase(value); }
        catch(IllegalArgumentException invalid) { return false; }
    }

    private Extract read(State state,long gen,Ticket ticket) {
        if(!current(state,gen,ticket))return null;
        Extract first=port.extract();
        if(!valid(first) || !current(state,gen,ticket))return null;
        if(first.text.length()>MAX_TEXT)return first;
        String before=port.before(MAX_TEXT+1);
        if(!current(state,gen,ticket))return null;
        String after=port.after(MAX_TEXT+1);
        if(!current(state,gen,ticket))return null;
        String selected=first.start==first.end ? "" : port.selectedText();
        if(!current(state,gen,ticket))return null;
        Extract last=port.extract();
        if(!current(state,gen,ticket) || !valid(last) || !Objects.equals(first.text,last.text)
            || first.start!=last.start || first.end!=last.end)return null;
        // Explicit prefix and field-end/suffix verification. Missing/short/long fragments refuse.
        if(!Objects.equals(before,first.text.substring(0,first.start))
            || !Objects.equals(after,first.text.substring(first.end))
            || !Objects.equals(selected,first.text.substring(first.start,first.end)))return null;
        return first;
    }
    private boolean current(State state,long gen,Ticket ticket) {
        return !ticket.expired(clock.now()) && generation.get()==gen && state.same(port.state());
    }
    private static boolean valid(Extract value) {
        return value!=null && value.text!=null && value.offset==0 && value.partialStart==-1 && value.partialEnd==-1
            && value.start>=0 && value.end>=value.start && value.end<=value.text.length();
    }
    private static String eligibility(State state,String pkg) {
        if(state==null || !state.selected)return "ime-not-selected";
        if(!("com.tencent.mm".equals(pkg)||"com.tencent.mobileqq".equals(pkg)) || !Objects.equals(pkg,state.packageName)
            || !state.connected || !state.active || !state.unlocked || state.connection==null)return "needs-focus";
        int variation=state.inputType & 0xff0;
        if((state.inputType&0xf)!=1 || !(variation==0 || variation==0x40 || variation==0x50)
            || sensitive(state.hints))return "private-editor-refused";
        return null;
    }
    private static boolean sensitive(String text) { return text!=null && (PRIVATE.matcher(text).find() || CODE.matcher(text).matches()); }
    private void prune() { proofs.entrySet().removeIf(entry -> clock.now()-entry.getValue().created>=TTL_MS || entry.getValue().generation!=generation.get()); }
    private static String digest(String value) {
        try { return java.util.Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))); }
        catch(java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }
    private static Reply refusal(String status) { return new Reply(status,"not-dispatched",false,false,false,false); }
    private static Reply uncertain(boolean acknowledged) { return new Reply("input-outcome-unverified","outcome-unverified",acknowledged,false,false,true); }
}
