package com.dsh.phonelife.voice;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Point;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** Existing service identity: UI evidence and explicit mutations share a single deadline-aware gate. */
public final class PhoneLifeAccessibilityService extends AccessibilityService {
    private static volatile PhoneLifeAccessibilityService connectedService;
    private final Handler mainHandler=new Handler(Looper.getMainLooper());
    private static final UiActionSession.MutationGate mutations=new UiActionSession.MutationGate();
    static UiActionSession.MutationGate mutationGate(){return mutations;}
    private final UiAccessibility ui=new UiAccessibility(this,mutations);
    private android.content.BroadcastReceiver screenOffReceiver;
    static PhoneLifeAccessibilityService connected(){return connectedService;}
    Handler main(){return mainHandler;}
    UiAccessibility ui(){return ui;}
    @Override protected void onServiceConnected(){
        super.onServiceConnected();
        ui.invalidate();
        connectedService=this;
        if(screenOffReceiver==null){
            screenOffReceiver=new android.content.BroadcastReceiver(){
                @Override public void onReceive(android.content.Context context,Intent intent){
                    if(Intent.ACTION_SCREEN_OFF.equals(intent.getAction())){
                        ui.invalidate();
                        ui.clearTransientNotices();
                        UiScreenshot.clear();
                        UiLocalSocketServer.publishScreenOff();
                    }
                }
            };
            android.content.IntentFilter filter=new android.content.IntentFilter(Intent.ACTION_SCREEN_OFF);
            if(android.os.Build.VERSION.SDK_INT>=33)registerReceiver(screenOffReceiver,filter,android.content.Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(screenOffReceiver,filter);
        }
    }
    @Override public void onAccessibilityEvent(AccessibilityEvent event){if(event!=null)ui.event(event);}
    @Override public void onInterrupt(){ui.invalidate();ui.clearTransientNotices();UiScreenshot.clear();UiLocalSocketServer.publishScreenOff();}
    private void unregisterScreenOff(){
        if(screenOffReceiver!=null){
            try{unregisterReceiver(screenOffReceiver);}catch(RuntimeException ignored){}
            screenOffReceiver=null;
        }
    }
    @Override public boolean onUnbind(Intent intent){if(connectedService==this)connectedService=null;unregisterScreenOff();ui.close();UiScreenshot.clear();UiLocalSocketServer.shutdown();return super.onUnbind(intent);}
    @Override public void onDestroy(){if(connectedService==this)connectedService=null;unregisterScreenOff();ui.close();UiScreenshot.clear();UiLocalSocketServer.shutdown();super.onDestroy();}

    private static UiActionSession.Ticket ticket(long duration){return new UiActionSession.Ticket(SystemClock.elapsedRealtime()+duration);}
    public static boolean dispatchPath(List<Point> points,int durationMs,Consumer<String> completion){return dispatchPath(points,durationMs,ticket(durationMs+5000L),completion);}
    public static boolean dispatchPath(List<Point> points,int durationMs,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null)return false;
        service.mainHandler.post(()->service.dispatchOnMain(points,durationMs,ticket,completion));return true;
    }
    public static boolean dispatchHold(int x,int y,int durationMs,Runnable onAccepted,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null)return false;
        UiActionSession.Ticket t=ticket(durationMs+5000L);
        service.mainHandler.post(()->service.dispatchHoldOnMain(x,y,durationMs,t,onAccepted,completion));return true;
    }
    public static final class StrokeSpec {
        final List<Point> points;
        final int startMs;
        final int durationMs;
        StrokeSpec(List<Point> points,int startMs,int durationMs){this.points=points;this.startMs=startMs;this.durationMs=durationMs;}
    }
    public static boolean dispatchPinch(int cx,int cy,int startSpan,int endSpan,int durationMs,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null)return false;
        service.mainHandler.post(()->service.dispatchPinchOnMain(cx,cy,startSpan,endSpan,durationMs,ticket,completion));return true;
    }
    public static boolean dispatchDrag(int fromX,int fromY,int toX,int toY,int holdMs,int durationMs,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null)return false;
        service.mainHandler.post(()->service.dispatchDragOnMain(fromX,fromY,toX,toY,holdMs,durationMs,ticket,completion));return true;
    }
    public static boolean dispatchMultiGesture(List<StrokeSpec> strokes,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null)return false;
        service.mainHandler.post(()->service.dispatchMultiGestureOnMain(strokes,ticket,completion));return true;
    }
    public static boolean performGlobal(int globalAction,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null)return false;
        service.mainHandler.post(()->service.performGlobalOnMain(globalAction,ticket,completion));return true;
    }
    public static void inputText(String text,String expectedPackage,String expectedId,Rect expectedBounds,Consumer<String> completion){inputText(text,expectedPackage,expectedId,expectedBounds,ticket(5000),completion);}
    public static void inputText(String text,String expectedPackage,String expectedId,Rect expectedBounds,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null){completion.accept("accessibility_disabled");return;}
        service.mainHandler.post(()->service.inputOnMain(text,expectedPackage,expectedId,expectedBounds,ticket,completion));
    }
    public static void sendVisible(String expectedPackage,Consumer<String> completion){sendVisible(expectedPackage,ticket(5000),completion);}
    public static void sendVisible(String expectedPackage,UiActionSession.Ticket ticket,Consumer<String> completion){
        PhoneLifeAccessibilityService service=connectedService;if(service==null){completion.accept("accessibility_disabled");return;}
        service.mainHandler.post(()->service.sendOnMain(expectedPackage,ticket,completion));
    }
    private boolean acquire(UiActionSession.Ticket ticket,Consumer<String> completion){
        if(connectedService!=this){complete(ticket,completion,"accessibility_disabled");return false;}
        if(ticket.stopped(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return false;}
        if(!mutations.acquire(ticket)){complete(ticket,completion,"busy");return false;}return true;
    }
    private static void complete(UiActionSession.Ticket ticket,Consumer<String> completion,String status){
        ticket.finish(ticket.attempted()?("completed".equals(status)?new UiActionSession.Reply("acknowledged","command-acknowledged",true,true,true):UiActionSession.unknown()):UiActionSession.refusal(status));
        completion.accept(status);
    }
    private void sendOnMain(String expectedPackage,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        AccessibilityNodeInfo root=null;List<AccessibilityNodeInfo> targets=new ArrayList<>();
        try{
            if(!("com.tencent.mm".equals(expectedPackage)||"com.tencent.mobileqq".equals(expectedPackage))){complete(ticket,completion,"send_context_invalid");return;}
            root=getRootInActiveWindow();
            if(root==null || !expectedPackage.contentEquals(root.getPackageName()==null?"":root.getPackageName())){complete(ticket,completion,"send_control_unavailable");return;}
            int[] budget={600};boolean complete=findSendNodes(root,expectedPackage,targets,0,budget);
            if(!complete || targets.size()!=1){complete(ticket,completion,targets.size()>1?"send_control_ambiguous":"send_control_unavailable");return;}
            AccessibilityNodeInfo target=targets.get(0);UiActionSession.Node before=UiAccessibility.identity(target);
            UiActionSession.State state=ui.state();
            if(!target.refresh() || !before.same(UiAccessibility.identity(target)) || !state.permits(UiAccessibility.identity(target)) || !state.same(ui.state())){complete(ticket,completion,"send_context_invalid");return;}
            if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            complete(ticket,completion,target.performAction(AccessibilityNodeInfo.ACTION_CLICK)?"completed":"send_rejected");
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"send_uncertain":"send_control_unavailable");}
        finally{for(AccessibilityNodeInfo target:targets)target.recycle();if(root!=null)root.recycle();mutations.release(ticket);}
    }
    /** Enumerates the bounded whole tree. Never chooses the first matching send control. */
    private static boolean findSendNodes(AccessibilityNodeInfo node,String expectedPackage,List<AccessibilityNodeInfo> targets,int depth,int[] budget){
        if(depth>40 || --budget[0]<0)return false;
        String pkg=node.getPackageName()==null?"":node.getPackageName().toString();
        String text=node.getText()==null?"":node.getText().toString().trim();String description=node.getContentDescription()==null?"":node.getContentDescription().toString().trim();
        boolean label="发送".equals(text)||"send".equalsIgnoreCase(text)||"发送".equals(description)||"send".equalsIgnoreCase(description);
        if(expectedPackage.equals(pkg) && node.isVisibleToUser() && node.isClickable() && label)targets.add(AccessibilityNodeInfo.obtain(node));
        if(targets.size()>1)return true;
        for(int i=0;i<node.getChildCount();i++){
            AccessibilityNodeInfo child=node.getChild(i);if(child==null)return false;
            try{if(!findSendNodes(child,expectedPackage,targets,depth+1,budget))return false;}finally{child.recycle();}
            if(targets.size()>1)return true;
        }return true;
    }
    private void inputOnMain(String text,String expectedPackage,String expectedId,Rect expectedBounds,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        AccessibilityNodeInfo root=null,focused=null;
        try{
            root=getRootInActiveWindow();focused=root==null?null:root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if(focused==null || !focused.refresh() || !focused.isFocused() || !focused.isEditable() || focused.isPassword()){complete(ticket,completion,"input_not_focused");return;}
            Rect bounds=new Rect();focused.getBoundsInScreen(bounds);
            String pkg=focused.getPackageName()==null?"":focused.getPackageName().toString(),id=focused.getViewIdResourceName()==null?"":focused.getViewIdResourceName();
            UiActionSession.Node node=UiAccessibility.identity(focused);UiActionSession.State state=ui.state();
            UiActionSession.Node inputNode=new UiActionSession.Node(node.packageName,node.resourceId,node.className,node.text,node.description,node.bounds,node.windowId,node.visible,node.enabled,true,node.password);
            if(!expectedPackage.equals(pkg)||!expectedId.equals(id)||!expectedBounds.equals(bounds)||!state.permits(inputNode)){complete(ticket,completion,"focus_changed");return;}
            String current=focused.getText()==null?"":focused.getText().toString();int start=focused.getTextSelectionStart(),end=focused.getTextSelectionEnd();
            if(start<0 || end<start || end>current.length())start=end=current.length();
            Bundle arguments=new Bundle();arguments.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,current.substring(0,start)+text+current.substring(end));
            if(!state.same(ui.state()) || !ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            complete(ticket,completion,focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,arguments)?"completed":"set_text_rejected");
        }catch(RuntimeException failure){complete(ticket,completion,"input_uncertain");}
        finally{if(focused!=null)focused.recycle();if(root!=null)root.recycle();mutations.release(ticket);}
    }
    private void dispatchOnMain(List<Point> points,int durationMs,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        boolean asynchronous=false;
        try{
            UiActionSession.State state=ui.state();if(!state.unlocked){complete(ticket,completion,"screen_locked");return;}
            Path path=new Path();Point first=points.get(0);path.moveTo(first.x,first.y);
            for(int i=1;i<points.size();i++){Point point=points.get(i);path.lineTo(point.x,point.y);}
            GestureDescription gesture=new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(path,0,durationMs)).build();
            if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            boolean accepted=dispatchGesture(gesture,new GestureResultCallback(){
                @Override public void onCompleted(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"completed");}
                @Override public void onCancelled(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"cancelled");}
            },mainHandler);
            asynchronous=accepted;if(!accepted)complete(ticket,completion,"rejected");
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"uncertain":"rejected");}
        finally{if(!asynchronous)mutations.release(ticket);}
    }
    private void dispatchHoldOnMain(int x,int y,int durationMs,UiActionSession.Ticket ticket,Runnable onAccepted,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        boolean asynchronous=false;
        try{
            UiActionSession.State state=ui.state();if(!state.unlocked){complete(ticket,completion,"screen_locked");return;}
            Path path=new Path();path.moveTo(x,y);path.lineTo(x,y);
            GestureDescription gesture=new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(path,0,durationMs)).build();
            if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            boolean accepted=dispatchGesture(gesture,new GestureResultCallback(){
                @Override public void onCompleted(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"completed");}
                @Override public void onCancelled(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"cancelled");}
            },mainHandler);
            asynchronous=accepted;
            if(accepted){if(onAccepted!=null)onAccepted.run();}
            else complete(ticket,completion,"rejected");
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"uncertain":"rejected");}
        finally{if(!asynchronous)mutations.release(ticket);}
    }
    private void dispatchPinchOnMain(int cx,int cy,int startSpan,int endSpan,int durationMs,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        boolean asynchronous=false;
        try{
            UiActionSession.State state=ui.state();if(!state.unlocked){complete(ticket,completion,"screen_locked");return;}
            int startHalf=Math.max(10,startSpan/2),endHalf=Math.max(10,endSpan/2);
            Path p1=new Path();p1.moveTo(Math.max(0,cx-startHalf),cy);p1.lineTo(Math.max(0,cx-endHalf),cy);
            Path p2=new Path();p2.moveTo(cx+startHalf,cy);p2.lineTo(cx+endHalf,cy);
            GestureDescription gesture=new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(p1,0,durationMs))
                .addStroke(new GestureDescription.StrokeDescription(p2,0,durationMs))
                .build();
            if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            boolean accepted=dispatchGesture(gesture,new GestureResultCallback(){
                @Override public void onCompleted(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"completed");}
                @Override public void onCancelled(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"cancelled");}
            },mainHandler);
            asynchronous=accepted;if(!accepted)complete(ticket,completion,"rejected");
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"uncertain":"rejected");}
        finally{if(!asynchronous)mutations.release(ticket);}
    }
    private void dispatchDragOnMain(int fromX,int fromY,int toX,int toY,int holdMs,int durationMs,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        boolean asynchronous=false;
        try{
            UiActionSession.State state=ui.state();if(!state.unlocked){complete(ticket,completion,"screen_locked");return;}
            if(holdMs>0 && android.os.Build.VERSION.SDK_INT>=26){
                Path holdPath=new Path();holdPath.moveTo(fromX,fromY);holdPath.lineTo(fromX,fromY);
                GestureDescription.StrokeDescription holdStroke=new GestureDescription.StrokeDescription(holdPath,0,holdMs,true);
                GestureDescription holdGesture=new GestureDescription.Builder().addStroke(holdStroke).build();
                if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
                boolean accepted=dispatchGesture(holdGesture,new GestureResultCallback(){
                    @Override public void onCompleted(GestureDescription description){
                        try{
                            Path movePath=new Path();movePath.moveTo(fromX,fromY);movePath.lineTo(toX,toY);
                            GestureDescription.StrokeDescription moveStroke=holdStroke.continueStroke(movePath,0,durationMs,false);
                            GestureDescription moveGesture=new GestureDescription.Builder().addStroke(moveStroke).build();
                            boolean cont=dispatchGesture(moveGesture,new GestureResultCallback(){
                                @Override public void onCompleted(GestureDescription d2){mutations.release(ticket);complete(ticket,completion,"completed");}
                                @Override public void onCancelled(GestureDescription d2){mutations.release(ticket);complete(ticket,completion,"cancelled");}
                            },mainHandler);
                            if(!cont){mutations.release(ticket);complete(ticket,completion,"rejected");}
                        }catch(RuntimeException e){mutations.release(ticket);complete(ticket,completion,"uncertain");}
                    }
                    @Override public void onCancelled(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"cancelled");}
                },mainHandler);
                asynchronous=accepted;if(!accepted)complete(ticket,completion,"rejected");
            }else{
                Path path=new Path();path.moveTo(fromX,fromY);path.lineTo(toX,toY);
                GestureDescription gesture=new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(path,0,durationMs)).build();
                if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
                boolean accepted=dispatchGesture(gesture,new GestureResultCallback(){
                    @Override public void onCompleted(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"completed");}
                    @Override public void onCancelled(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"cancelled");}
                },mainHandler);
                asynchronous=accepted;if(!accepted)complete(ticket,completion,"rejected");
            }
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"uncertain":"rejected");}
        finally{if(!asynchronous)mutations.release(ticket);}
    }
    private void dispatchMultiGestureOnMain(List<StrokeSpec> strokes,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        boolean asynchronous=false;
        try{
            UiActionSession.State state=ui.state();if(!state.unlocked){complete(ticket,completion,"screen_locked");return;}
            GestureDescription.Builder builder=new GestureDescription.Builder();
            for(StrokeSpec spec:strokes){
                Path path=new Path();
                Point first=spec.points.get(0);
                path.moveTo(first.x,first.y);
                if(spec.points.size()==1){
                    path.lineTo(first.x,first.y);
                }else{
                    for(int i=1;i<spec.points.size();i++){Point pt=spec.points.get(i);path.lineTo(pt.x,pt.y);}
                }
                builder.addStroke(new GestureDescription.StrokeDescription(path,spec.startMs,spec.durationMs));
            }
            GestureDescription gesture=builder.build();
            if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            boolean accepted=dispatchGesture(gesture,new GestureResultCallback(){
                @Override public void onCompleted(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"completed");}
                @Override public void onCancelled(GestureDescription description){mutations.release(ticket);complete(ticket,completion,"cancelled");}
            },mainHandler);
            asynchronous=accepted;if(!accepted)complete(ticket,completion,"rejected");
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"uncertain":"rejected");}
        finally{if(!asynchronous)mutations.release(ticket);}
    }
    private void performGlobalOnMain(int globalAction,UiActionSession.Ticket ticket,Consumer<String> completion){
        if(!acquire(ticket,completion))return;
        try{
            if(!ticket.begin(SystemClock.elapsedRealtime())){ticket.timeout();completion.accept("uncertain");return;}
            boolean ok=performGlobalAction(globalAction);
            complete(ticket,completion,ok?"completed":"rejected");
        }catch(RuntimeException failure){complete(ticket,completion,ticket.attempted()?"uncertain":"rejected");}
        finally{mutations.release(ticket);}
    }
}
