package com.dsh.phonelife.voice;

import android.app.KeyguardManager;
import android.app.Notification;
import android.graphics.Point;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Parcelable;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.SparseArray;
import android.view.Display;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

/** MAIN-thread-only Android port. No background root selection, persistence or pixel hash gate. */
final class UiAccessibility implements UiActionSession.Port {
    private static final int MAX_BYTES=256*1024,MAX_DEPTH=40,MAX_TEXT=512;
    private static final int MAX_TRANSIENT_NOTICES=10,MAX_NOTICE_CHARS=160;
    private static final long TRANSIENT_NOTICE_TTL_MS=30_000L,TRANSIENT_DEDUP_MS=3_000L;
    private static final Pattern NOTICE_CREDENTIAL=Pattern.compile("验证码|校验码|动态码|授权码|认证码|口令|密码|令牌|密钥|凭据|verification|one.?time|password|passcode|otp|credential|secret|api.?key|access.?key|security.?code",Pattern.CASE_INSENSITIVE);
    private static final Pattern NOTICE_SECRET_TOKEN=Pattern.compile("(?i)(?:bearer\\s+\\S+|[A-Za-z0-9_+/=-]{32,})");
    private static final class TransientNotice {
        final String at,packageName,kind,text;
        final long elapsedMs;
        TransientNotice(String at,long elapsedMs,String packageName,String kind,String text){
            this.at=at;this.elapsedMs=elapsedMs;this.packageName=packageName;this.kind=kind;this.text=text;
        }
    }
    private final PhoneLifeAccessibilityService service;
    final UiActionSession actions;
    private final Map<String,AccessibilityNodeInfo> retained=new LinkedHashMap<>();
    private final Deque<TransientNotice> transientNotices=new ArrayDeque<>();
    private String session=UUID.randomUUID().toString(),activity="",activityPackage="";
    private long generation=1,eventSequence,rawEventSequence;
    private int snapshotWindowId=-1;
    private final List<String> eventSummary=new ArrayList<>();
    UiAccessibility(PhoneLifeAccessibilityService service,UiActionSession.MutationGate gate){
        this.service=service;actions=new UiActionSession(this,SystemClock::elapsedRealtime,gate);
    }
    void invalidate(){generation++;actions.clear();}
    void clearTransientNotices(){synchronized(transientNotices){transientNotices.clear();}}
    void close(){invalidate();clearTransientNotices();}
    void event(AccessibilityEvent event){
        rawEventSequence++;
        int type=event.getEventType();
        captureTransientNotice(event,type);
        eventSummary.add("type="+type+",window="+event.getWindowId()+",snapshotWindow="+snapshotWindowId+",lagMs="+Math.max(0,SystemClock.uptimeMillis()-event.getEventTime()));
        if(eventSummary.size()>8)eventSummary.remove(0);
        if(type==AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED){
            // Event class is reported as such, never presented as an authoritative ActivityManager activity.
            activity=text(event.getClassName());activityPackage=text(event.getPackageName());
        }
        boolean topology=type==AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED || type==AccessibilityEvent.TYPE_WINDOWS_CHANGED;
        if(!UiEvidenceScope.affectsObservation(event.getWindowId(),snapshotWindowId,topology))return;
        eventSequence++;
        if((type & (AccessibilityEvent.TYPE_VIEW_CLICKED|AccessibilityEvent.TYPE_VIEW_LONG_CLICKED|AccessibilityEvent.TYPE_VIEW_SELECTED
            |AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED|AccessibilityEvent.TYPE_WINDOWS_CHANGED
            |AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED|AccessibilityEvent.TYPE_VIEW_SCROLLED
            |AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED|AccessibilityEvent.TYPE_VIEW_TEXT_SELECTION_CHANGED
            |AccessibilityEvent.TYPE_VIEW_FOCUSED|AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED
            |AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUS_CLEARED))!=0){
            invalidate();
            UiLocalSocketServer.publishUiEvent(
                text(event.getPackageName()),
                event.getWindowId(),
                type,
                topology,
                eventSequence,
                generation
            );
        }
    }
    private static final class Scene implements AutoCloseable {
        final List<AccessibilityWindowInfo> windows=new ArrayList<>();
        final List<Integer> displays=new ArrayList<>();
        final List<UiActionSession.Window> rules=new ArrayList<>();
        final JSONArray metadata=new JSONArray();
        AccessibilityNodeInfo root;UiActionSession.State state;
        boolean windowsComplete=true;
        public void close(){if(root!=null)root.recycle();for(AccessibilityWindowInfo w:windows)w.recycle();}
    }
    private Scene scene() {
        Scene out=new Scene();
        try {
            if(Build.VERSION.SDK_INT>=30){
                SparseArray<List<AccessibilityWindowInfo>> displays=service.getWindowsOnAllDisplays();
                for(int i=0;i<displays.size();i++)for(AccessibilityWindowInfo w:displays.valueAt(i)){out.windows.add(w);out.displays.add(displays.keyAt(i));}
            }else for(AccessibilityWindowInfo w:service.getWindows()){out.windows.add(w);out.displays.add(Display.DEFAULT_DISPLAY);}
            out.root=service.getRootInActiveWindow();
            int activeId=out.root==null?-1:out.root.getWindowId();
            String foreground=out.root==null?"":text(out.root.getPackageName());
            int displayId=Display.DEFAULT_DISPLAY;
            for(int i=0;i<out.windows.size();i++)if(out.windows.get(i).getId()==activeId)displayId=out.displays.get(i);
            Display display=service.getSystemService(DisplayManager.class).getDisplay(displayId);
            Point size=new Point();if(display!=null)display.getRealSize(size);
            for(int i=0;i<out.windows.size();i++){
                AccessibilityWindowInfo w=out.windows.get(i);int wd=out.displays.get(i);Rect bounds=new Rect();w.getBoundsInScreen(bounds);
                AccessibilityNodeInfo root=null;String pkg="",rootStatus="unavailable";
                try{root=w.getRoot();if(root!=null){pkg=text(root.getPackageName());rootStatus="available";}}
                catch(RuntimeException inaccessible){rootStatus="error";out.windowsComplete=false;}
                finally{if(root!=null)root.recycle();}
                JSONObject item=new JSONObject().put("windowId",w.getId()).put("type",w.getType()).put("layer",w.getLayer())
                    .put("displayId",wd).put("bounds",rect(bounds)).put("package",pkg).put("active",w.isActive()).put("focused",w.isFocused())
                    .put("accessibilityFocused",w.isAccessibilityFocused()).put("rootStatus",rootStatus)
                    .put("title",clip(w.getTitle())).put("secure",JSONObject.NULL).put("secureEvidence","unknown");
                if(Build.VERSION.SDK_INT>=33)item.put("pictureInPicture",w.isInPictureInPictureMode());
                if(out.metadata.toString().getBytes(StandardCharsets.UTF_8).length+item.toString().getBytes(StandardCharsets.UTF_8).length>48*1024){out.windowsComplete=false;continue;}
                out.metadata.put(item);
                if(wd==displayId)out.rules.add(new UiActionSession.Window(w.getId(),w.getType(),w.getLayer(),array(bounds),pkg,w.isActive(),w.isFocused()));
            }
            KeyguardManager keyguard=service.getSystemService(KeyguardManager.class);PowerManager power=service.getSystemService(PowerManager.class);
            boolean unlocked=PhoneLifeAccessibilityService.connected()==service && keyguard!=null && !keyguard.isKeyguardLocked()
                && power!=null && power.isInteractive() && out.windowsComplete;
            out.state=new UiActionSession.State(session,generation,foreground,displayId,size.x,size.y,display==null?-1:display.getRotation(),activeId,unlocked,out.rules);
            return out;
        }catch(RuntimeException|JSONException unavailable){out.close();throw new IllegalStateException("window-metadata-unavailable",unavailable);}
    }
    @Override public UiActionSession.Node refresh(String ref){AccessibilityNodeInfo n=retained.get(ref);return n!=null && n.refresh()?identity(n):null;}
    @Override public UiActionSession.State state(){try(Scene s=scene()){return s.state;}}
    @Override public boolean click(String ref){return retained.get(ref).performAction(AccessibilityNodeInfo.ACTION_CLICK);}
    @Override public void release(String ref){AccessibilityNodeInfo node=retained.remove(ref);if(node!=null)node.recycle();}
    static UiActionSession.Node identity(AccessibilityNodeInfo n){
        Rect b=new Rect();n.getBoundsInScreen(b);
        return new UiActionSession.Node(text(n.getPackageName()),text(n.getViewIdResourceName()),text(n.getClassName()),
            digest(text(n.getText())),digest(text(n.getContentDescription())),array(b),n.getWindowId(),n.isVisibleToUser(),n.isEnabled(),n.isClickable(),n.isPassword());
    }
    JSONObject snapshot(String observation,String expectedPackage,int maxNodes)throws JSONException {
        long start=SystemClock.elapsedRealtime();actions.clear();String snapshot=UUID.randomUUID().toString();
        try(Scene scene=scene()){
            UiActionSession.State s=scene.state;snapshotWindowId=s.activeWindowId;
            JSONObject out=UiBridge.status("completed").put("observationId",observation).put("snapshotId",snapshot).put("serviceSessionId",session)
                .put("generation",generation).put("eventSequence",eventSequence).put("rawEventSequence",rawEventSequence).put("eventSummary",new JSONArray(eventSummary)).put("capturedAt",Instant.now().toString()).put("capturedElapsedMs",start)
                .put("displayId",s.displayId).put("width",s.width).put("height",s.height).put("rotation",s.rotation)
                .put("activeWindowId",s.activeWindowId).put("foregroundPackage",s.packageName).put("windows",scene.metadata)
                .put("windowFingerprint",digest(s.fingerprint())).put("secureWindow",JSONObject.NULL).put("secureEvidence","unknown")
                .put("activity",JSONObject.NULL).put("activitySource","unavailable")
                .put("windowEventClass",s.packageName.equals(activityPackage)?clip(activity):"")
                .put("transientNotices",transientNoticesJson(start))
                .put("insets",new JSONObject().put("known",false));
            JSONArray nodes=new JSONArray(),diagnostics=new JSONArray();out.put("nodes",nodes).put("diagnostics",diagnostics);
            boolean current=false;
            for(UiActionSession.Window w:s.windows)if(w.id==s.activeWindowId && w.active && expectedPackage.equals(w.packageName))current=true;
            Walk walk=new Walk(observation,snapshot,s,start,Math.min(600,maxNodes),nodes);
            if(!scene.windowsComplete)diagnostics.put("window-metadata-incomplete");
            if(scene.root==null)diagnostics.put("active-root-unavailable");
            else if(!current || !expectedPackage.equals(s.packageName))diagnostics.put("expected-package-not-active");
            else walk.visit(scene.root,null,0);
            if(walk.truncated)diagnostics.put("tree-budget-exhausted");
            if(walk.inaccessible)diagnostics.put("node-read-incomplete");
            if(walk.textTruncated)diagnostics.put("text-truncated");
            boolean complete=current && scene.root!=null && scene.windowsComplete && !walk.truncated && !walk.inaccessible && !walk.textTruncated;
            String treeStatus=nodes.length()==0?(scene.root==null || !current?"unavailable":"empty"):
                nodes.length()==1?"root-only":complete?"complete":"truncated";
            out.put("treeStatus",treeStatus).put("complete",complete).put("truncated",walk.truncated||walk.textTruncated)
                .put("passwordEvidence",walk.password?"positive":complete?"negative":"unknown")
                .put("elapsedMs",SystemClock.elapsedRealtime()-start);
            if(out.toString().getBytes(StandardCharsets.UTF_8).length>MAX_BYTES){actions.clear();return UiBridge.status("snapshot-too-large").put("observationId",observation).put("complete",false);}
            // No delayed reader may retain stale node copies indefinitely.
            service.main().postDelayed(()->{if(snapshot.equals(lastSnapshot))actions.clear();},15000);
            lastSnapshot=snapshot;
            return out;
        }
    }
    private String lastSnapshot="";
    private final class Walk {
        final String observation,snapshot;final UiActionSession.State state;final long captured;final int max;final JSONArray nodes;
        int bytes=64*1024,visits;boolean truncated,inaccessible,textTruncated,password;
        boolean exhausted(){return nodes.length()>=max || visits>=1200 || SystemClock.elapsedRealtime()-captured>=2000;}
        Walk(String observation,String snapshot,UiActionSession.State state,long captured,int max,JSONArray nodes){this.observation=observation;this.snapshot=snapshot;this.state=state;this.captured=captured;this.max=max;this.nodes=nodes;}
        void visit(AccessibilityNodeInfo node,String parent,int depth){
            if(exhausted() || depth>MAX_DEPTH){truncated=true;return;}
            visits++;
            try{
                if(!state.packageName.equals(text(node.getPackageName())) || node.getWindowId()!=state.activeWindowId){inaccessible=true;return;}
                Rect b=new Rect();node.getBoundsInScreen(b);boolean privateNode=node.isPassword();password|=privateNode;
                if(!UiEvidenceScope.validScreenBounds(b.left,b.top,b.right,b.bottom,state.width,state.height)){
                    // OEMs can return inverted clipped rectangles for offscreen scroll children.
                    // Do not turn these into node refs, but still inspect descendants/password flags.
                    if(node.isVisibleToUser())inaccessible=true;
                    visitChildren(node,parent,depth);return;
                }
                String ref=UUID.randomUUID().toString();
                JSONArray actions=new JSONArray();for(AccessibilityNodeInfo.AccessibilityAction a:node.getActionList())if(actions.length()<64)actions.put(a.getId());
                CharSequence rawText=privateNode?"":node.getText(),rawDescription=privateNode?"":node.getContentDescription();
                textTruncated|=(rawText!=null && rawText.length()>MAX_TEXT)||(rawDescription!=null && rawDescription.length()>MAX_TEXT);
                JSONObject item=new JSONObject().put("nodeRef",ref).put("parentRef",parent==null?JSONObject.NULL:parent)
                    .put("windowId",node.getWindowId()).put("package",clip(node.getPackageName())).put("resourceId",clip(node.getViewIdResourceName()))
                    .put("className",clip(node.getClassName())).put("text",clip(rawText)).put("description",clip(rawDescription)).put("bounds",rect(b))
                    .put("visible",node.isVisibleToUser()).put("enabled",node.isEnabled()).put("clickable",node.isClickable()).put("editable",node.isEditable())
                    .put("password",privateNode).put("focused",node.isFocused()).put("focusable",node.isFocusable()).put("scrollable",node.isScrollable())
                    .put("selected",node.isSelected()).put("checkable",node.isCheckable()).put("checked",node.isChecked()).put("longClickable",node.isLongClickable())
                    .put("accessibilityFocused",node.isAccessibilityFocused()).put("dismissable",node.isDismissable()).put("multiLine",node.isMultiLine())
                    .put("contentInvalid",node.isContentInvalid()).put("contextClickable",node.isContextClickable()).put("actions",actions);
                int size=item.toString().getBytes(StandardCharsets.UTF_8).length+1;
                if(bytes+size>MAX_BYTES-1024){truncated=true;return;}
                bytes+=size;nodes.put(item);retained.put(ref,AccessibilityNodeInfo.obtain(node));actions().retain(ref,observation,snapshot,state,identity(node),captured);
                visitChildren(node,ref,depth);
            }catch(RuntimeException|JSONException unreadable){inaccessible=true;}
        }
        void visitChildren(AccessibilityNodeInfo node,String parent,int depth){
            int count=node.getChildCount();
            for(int i=0;i<count;i++){
                if(exhausted() || bytes>=MAX_BYTES-1024){truncated=true;break;}
                AccessibilityNodeInfo child=node.getChild(i);if(child==null){visits++;inaccessible=true;continue;}
                try{visit(child,parent,depth+1);}finally{child.recycle();}
            }
        }
        UiActionSession actions(){return UiAccessibility.this.actions;}
    }
    private void captureTransientNotice(AccessibilityEvent event,int type){
        String pkg=text(event.getPackageName()).trim();
        if(pkg.isEmpty() || "com.dsh.phonelife.voice".equals(pkg))return;
        String kind=null,raw="";
        if(type==AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED){
            Parcelable parcel=event.getParcelableData();
            if(parcel instanceof Notification){
                Notification n=(Notification)parcel;
                if(n.visibility==Notification.VISIBILITY_SECRET || (n.flags & Notification.FLAG_GROUP_SUMMARY)!=0)return;
                kind="notification";
                String title="",body="";
                if(n.extras!=null){
                    title=cleanNotice(n.extras.getCharSequence(Notification.EXTRA_TITLE));
                    CharSequence big=n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
                    body=cleanNotice(big!=null?big:n.extras.getCharSequence(Notification.EXTRA_TEXT));
                }
                if(!title.isEmpty() && !body.isEmpty() && !body.contains(title))raw=title+"："+body;
                else raw=!body.isEmpty()?body:!title.isEmpty()?title:cleanNotice(n.tickerText);
                if(raw.isEmpty())raw=extractEventText(event);
            }else{
                kind="toast";
                raw=extractEventText(event);
            }
        }else if(type==AccessibilityEvent.TYPE_ANNOUNCEMENT){
            kind="announcement";
            raw=extractEventText(event);
        }else if(type==AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED){
            String cls=text(event.getClassName()).toLowerCase(Locale.ROOT);
            if(cls.contains("toast") || cls.contains("snackbar")){
                kind="window-toast";
                raw=extractEventText(event);
            }
        }
        if(kind==null)return;
        String cleaned=cleanNotice(raw);
        if(cleaned.length()<2 || NOTICE_CREDENTIAL.matcher(cleaned).find())return;
        cleaned=NOTICE_SECRET_TOKEN.matcher(cleaned).replaceAll("[redacted]");
        if(cleaned.length()>MAX_NOTICE_CHARS)cleaned=cleaned.substring(0,MAX_NOTICE_CHARS);
        long nowElapsed=SystemClock.elapsedRealtime();
        String nowIso=Instant.now().toString();
        synchronized(transientNotices){
            pruneTransientNoticesLocked(nowElapsed);
            for(Iterator<TransientNotice> it=transientNotices.iterator();it.hasNext();){
                TransientNotice prior=it.next();
                if(prior.packageName.equals(pkg) && prior.text.equals(cleaned) && nowElapsed-prior.elapsedMs<TRANSIENT_DEDUP_MS){
                    it.remove();
                    break;
                }
            }
            transientNotices.addLast(new TransientNotice(nowIso,nowElapsed,pkg,kind,cleaned));
            while(transientNotices.size()>MAX_TRANSIENT_NOTICES)transientNotices.removeFirst();
        }
    }
    private void pruneTransientNoticesLocked(long nowElapsed){
        while(!transientNotices.isEmpty()){
            TransientNotice head=transientNotices.peekFirst();
            if(head==null || nowElapsed-head.elapsedMs>TRANSIENT_NOTICE_TTL_MS)transientNotices.removeFirst();
            else break;
        }
    }
    private JSONArray transientNoticesJson(long nowElapsed)throws JSONException {
        JSONArray out=new JSONArray();
        synchronized(transientNotices){
            pruneTransientNoticesLocked(nowElapsed);
            int skip=Math.max(0,transientNotices.size()-8);
            int idx=0;
            for(TransientNotice n:transientNotices){
                if(idx++<skip)continue;
                out.put(new JSONObject()
                    .put("at",n.at)
                    .put("ageMs",Math.max(0L,nowElapsed-n.elapsedMs))
                    .put("package",n.packageName)
                    .put("kind",n.kind)
                    .put("text",n.text)
                    .put("source","accessibility"));
            }
        }
        return out;
    }
    private static String extractEventText(AccessibilityEvent event){
        StringBuilder sb=new StringBuilder();
        List<CharSequence> texts=event.getText();
        if(texts!=null){
            for(CharSequence part:texts){
                String s=cleanNotice(part);
                if(s.isEmpty())continue;
                if(sb.length()>0)sb.append(' ');
                sb.append(s);
                if(sb.length()>=MAX_NOTICE_CHARS*2)break;
            }
        }
        if(sb.length()==0)return cleanNotice(event.getContentDescription());
        return sb.toString();
    }
    private static String cleanNotice(CharSequence value){
        if(value==null)return "";
        return value.toString().replaceAll("[\\p{Cntrl}\\s]+"," ").trim();
    }
    static int[] array(Rect b){return new int[]{b.left,b.top,b.right,b.bottom};}
    static JSONArray rect(Rect b){return new JSONArray().put(b.left).put(b.top).put(b.right).put(b.bottom);}
    private static String text(CharSequence value){return value==null?"":value.toString();}
    private static String clip(CharSequence value){return value==null?"":value.subSequence(0,Math.min(MAX_TEXT,value.length())).toString();}
    static String digest(String value){
        try{byte[] bytes=MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));StringBuilder out=new StringBuilder();for(byte b:bytes)out.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return out.toString();}
        catch(java.security.NoSuchAlgorithmException impossible){throw new AssertionError(impossible);}
    }
}
