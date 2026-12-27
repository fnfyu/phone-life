package com.dsh.phonelife.voice;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Point;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Surface;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityManager;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Fixed read/click surface. Called only after the provider's shell UID / manifest INJECT_EVENTS gate. */
final class UiBridge {
    static boolean handles(String method){return "ui_capabilities".equals(method)||"ui_snapshot".equals(method)||"ui_click".equals(method)
        ||"ui_cancel".equals(method)||"ui_screenshot".equals(method)||"ui_screenshot_read".equals(method)||"ui_socket_info".equals(method)
        ||"device_senses".equals(method)||"ui_pinch".equals(method)||"ui_drag".equals(method)
        ||"ui_multi_gesture".equals(method)||"ui_global_action".equals(method)||"ui_clipboard_set".equals(method)||"ui_clipboard_get".equals(method);}
    static JSONObject status(String status){try{return new JSONObject().put("status",status).put("uiProtocolVersion",1);}catch(JSONException impossible){throw new AssertionError(impossible);}}
    static Bundle envelope(JSONObject data){Bundle out=new Bundle();out.putString("result_b64",Base64.encodeToString(data.toString().getBytes(StandardCharsets.UTF_8),Base64.URL_SAFE|Base64.NO_WRAP));return out;}
    static Bundle call(Context context,String method,String arg){
        try{
            if(arg!=null && arg.length()>32768)return envelope(failure(method,"","invalid-request"));
            JSONObject req=new JSONObject(new String(Base64.decode(arg==null?"e30=":arg,Base64.URL_SAFE|Base64.NO_WRAP),StandardCharsets.UTF_8));
            return envelope(callJson(context,method,req));
        }catch(Exception invalid){
            return envelope(failure(method,"","invalid-request"));
        }
    }
    static JSONObject callJson(Context context,String method,JSONObject req){
        String requestId="";UiActionSession.Ticket clickTicket=null;
        try{
            if("ui_click".equals(method)||"ui_cancel".equals(method))requestId=string(req,"requestId");
            if("ui_capabilities".equals(method))return capabilities(context);
            if("device_senses".equals(method))return deviceSenses(context);
            if("ui_socket_info".equals(method))return UiLocalSocketServer.ensureStarted(context);
            if("ui_screenshot_read".equals(method))return UiScreenshot.read(req);
            if("ui_clipboard_set".equals(method))return clipboardSet(context,req);
            if("ui_clipboard_get".equals(method))return clipboardGet(context);
            PhoneLifeAccessibilityService service=PhoneLifeAccessibilityService.connected();
            if(service==null)return failure(method,requestId,"accessibility-disconnected");
            if("ui_multi_gesture".equals(method)){
                JSONArray rawStrokes=req.getJSONArray("strokes");
                if(rawStrokes.length()<1||rawStrokes.length()>5)return status("invalid-request");
                List<PhoneLifeAccessibilityService.StrokeSpec> strokes=new ArrayList<>(rawStrokes.length());
                int maxEnd=0;
                for(int i=0;i<rawStrokes.length();i++){
                    JSONObject stObj=rawStrokes.getJSONObject(i);
                    JSONArray rawPoints=stObj.getJSONArray("points");
                    if(rawPoints.length()<1||rawPoints.length()>12)return status("invalid-request");
                    List<Point> pts=new ArrayList<>(rawPoints.length());
                    for(int j=0;j<rawPoints.length();j++){
                        JSONObject ptObj=rawPoints.getJSONObject(j);
                        int px=integer(ptObj,"x"),py=integer(ptObj,"y");
                        if(px<0||py<0||px>20000||py>20000)return status("invalid-request");
                        pts.add(new Point(px,py));
                    }
                    int startMs=stObj.has("startMs")?integer(stObj,"startMs"):0;
                    int duration=integer(stObj,"duration");
                    if(startMs<0||startMs>3000||duration<50||duration>3000||startMs+duration>4500)return status("invalid-request");
                    if(startMs+duration>maxEnd)maxEnd=startMs+duration;
                    strokes.add(new PhoneLifeAccessibilityService.StrokeSpec(pts,startMs,duration));
                }
                UiActionSession.Ticket ticket=new UiActionSession.Ticket(SystemClock.elapsedRealtime()+maxEnd+5000L);
                CountDownLatch finished=new CountDownLatch(1);AtomicReference<String> st=new AtomicReference<>("uncertain");
                boolean queued=PhoneLifeAccessibilityService.dispatchMultiGesture(strokes,ticket,value->{st.set(value);finished.countDown();});
                if(!queued)return status("accessibility-disconnected");
                if(!finished.await(maxEnd+5000L,TimeUnit.MILLISECONDS)){ticket.timeout();return status("uncertain");}
                return status(st.get());
            }
            if("ui_global_action".equals(method)){
                String act=string(req,"action");
                int code=resolveGlobalActionCode(act);
                if(code==-1)return status("invalid-request");
                if(code==-2)return status("unsupported-api");
                UiActionSession.Ticket ticket=new UiActionSession.Ticket(SystemClock.elapsedRealtime()+5000L);
                CountDownLatch finished=new CountDownLatch(1);AtomicReference<String> st=new AtomicReference<>("uncertain");
                boolean queued=PhoneLifeAccessibilityService.performGlobal(code,ticket,value->{st.set(value);finished.countDown();});
                if(!queued)return status("accessibility-disconnected");
                if(!finished.await(5000L,TimeUnit.MILLISECONDS)){ticket.timeout();return status("uncertain");}
                return status(st.get());
            }
            if("ui_pinch".equals(method)){
                int cx=integer(req,"cx"),cy=integer(req,"cy"),startSpan=integer(req,"startSpan"),endSpan=integer(req,"endSpan"),duration=integer(req,"duration");
                if(cx<0||cy<0||cx>20000||cy>20000||startSpan<20||startSpan>20000||endSpan<20||endSpan>20000||duration<100||duration>3000)return status("invalid-request");
                UiActionSession.Ticket ticket=new UiActionSession.Ticket(SystemClock.elapsedRealtime()+duration+5000L);
                CountDownLatch finished=new CountDownLatch(1);AtomicReference<String> st=new AtomicReference<>("uncertain");
                boolean queued=PhoneLifeAccessibilityService.dispatchPinch(cx,cy,startSpan,endSpan,duration,ticket,value->{st.set(value);finished.countDown();});
                if(!queued)return status("accessibility-disconnected");
                if(!finished.await(duration+5000L,TimeUnit.MILLISECONDS)){ticket.timeout();return status("uncertain");}
                return status(st.get());
            }
            if("ui_drag".equals(method)){
                int fx=integer(req,"fromX"),fy=integer(req,"fromY"),tx=integer(req,"toX"),ty=integer(req,"toY");
                int holdMs=req.has("holdMs")?integer(req,"holdMs"):150;
                int duration=req.has("duration")?integer(req,"duration"):500;
                if(fx<0||fy<0||tx<0||ty<0||fx>20000||fy>20000||tx>20000||ty>20000||holdMs<0||holdMs>1500||duration<100||duration>3000)return status("invalid-request");
                UiActionSession.Ticket ticket=new UiActionSession.Ticket(SystemClock.elapsedRealtime()+holdMs+duration+5000L);
                CountDownLatch finished=new CountDownLatch(1);AtomicReference<String> st=new AtomicReference<>("uncertain");
                boolean queued=PhoneLifeAccessibilityService.dispatchDrag(fx,fy,tx,ty,holdMs,duration,ticket,value->{st.set(value);finished.countDown();});
                if(!queued)return status("accessibility-disconnected");
                if(!finished.await(holdMs+duration+5000L,TimeUnit.MILLISECONDS)){ticket.timeout();return status("uncertain");}
                return status(st.get());
            }
            if("ui_click".equals(method)){
                long now=SystemClock.elapsedRealtime();
                long deadline=req.has("deadlineElapsedMs")?number(req,"deadlineElapsedMs"):0;
                UiActionSession.Click click=new UiActionSession.Click(string(req,"requestId"),string(req,"observationId"),string(req,"snapshotId"),string(req,"serviceSessionId"),
                    number(req,"generation"),string(req,"nodeRef"),string(req,"expectedPackage"),integer(req,"windowId"),integer(req,"displayId"),
                    integer(req,"width"),integer(req,"height"),integer(req,"rotation"),number(req,"maxAgeMs"),deadline);
                if(click.width<=0 || click.height<=0 || click.displayId<0 || click.windowId<0 || click.rotation<0 || click.rotation>3 || click.maxAgeMs<=0 || click.maxAgeMs>15000 || deadline<0)return failure(method,requestId,"invalid-request");
                UiActionSession.Ticket ticket=service.ui().actions.submit(click);clickTicket=ticket;
                service.main().post(()->{
                    if(PhoneLifeAccessibilityService.connected()!=service)ticket.finish(UiActionSession.refusal("accessibility-disconnected"));
                    else service.ui().actions.execute(click,ticket);
                });
                try{if(!ticket.await(Math.min(5000,Math.max(0,ticket.deadline-now))))ticket.timeout();}
                catch(InterruptedException interrupted){Thread.currentThread().interrupt();ticket.timeout();}
                return receipt(click.requestId,ticket.result());
            }
            if("ui_cancel".equals(method)){String id=string(req,"requestId");return receipt(id,service.ui().actions.cancel(id));}
            if("ui_screenshot".equals(method))return UiScreenshot.capture(service,string(req,"observationId"),integer(req,"displayId"));
            String observation=string(req,"observationId"),pkg=string(req,"expectedPackage");
            int max=req.has("maxNodes")?integer(req,"maxNodes"):600;if(max<1 || max>600)return status("invalid-request");
            CountDownLatch finished=new CountDownLatch(1);AtomicReference<JSONObject> result=new AtomicReference<>();
            // Read-only task still has a deadline so abandoned queued snapshots do not read private data later.
            UiActionSession.Ticket ticket=new UiActionSession.Ticket(SystemClock.elapsedRealtime()+5000);
            service.main().post(()->{
                try{
                    if(ticket.stopped(SystemClock.elapsedRealtime()))return;
                    if(PhoneLifeAccessibilityService.connected()!=service)result.set(status("accessibility-disconnected"));
                    else result.set(service.ui().snapshot(observation,pkg,max));
                }catch(RuntimeException|JSONException failure){result.set(status("snapshot-unavailable"));}
                finally{finished.countDown();}
            });
            try{if(!finished.await(5000,TimeUnit.MILLISECONDS)){ticket.timeout();return status("snapshot-timeout").put("observationId",observation);}}
            catch(InterruptedException interrupted){Thread.currentThread().interrupt();ticket.timeout();return status("snapshot-timeout").put("observationId",observation);}
            return result.get()==null?status("snapshot-timeout"):result.get();
        }catch(Exception invalid){
            if(clickTicket!=null){
                UiActionSession.Reply reply=clickTicket.timeout();
                try{return receipt(requestId,reply);}catch(JSONException impossible){throw new AssertionError(impossible);}
            }
            return failure(method,requestId,"invalid-request");
        }
    }
    private static int resolveGlobalActionCode(String name){
        if("notifications".equals(name))return AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS;
        if("quick_settings".equals(name))return AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS;
        if("split_screen".equals(name))return AccessibilityService.GLOBAL_ACTION_TOGGLE_SPLIT_SCREEN;
        if("power_dialog".equals(name))return AccessibilityService.GLOBAL_ACTION_POWER_DIALOG;
        if("recents".equals(name))return AccessibilityService.GLOBAL_ACTION_RECENTS;
        if("home".equals(name))return AccessibilityService.GLOBAL_ACTION_HOME;
        if("back".equals(name))return AccessibilityService.GLOBAL_ACTION_BACK;
        if("lock_screen".equals(name))return Build.VERSION.SDK_INT>=28?AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN:-2;
        if("take_screenshot".equals(name))return Build.VERSION.SDK_INT>=28?AccessibilityService.GLOBAL_ACTION_TAKE_SCREENSHOT:-2;
        if("dismiss_notifications".equals(name))return Build.VERSION.SDK_INT>=31?AccessibilityService.GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE:-2;
        return -1;
    }
    private static JSONObject clipboardSet(Context context,JSONObject req)throws Exception {
        if(!req.has("text")||!(req.get("text") instanceof String))return status("invalid-request");
        String text=req.getString("text");
        if(text.getBytes(StandardCharsets.UTF_8).length>16384)return status("invalid-request");
        CountDownLatch latch=new CountDownLatch(1);
        AtomicReference<String> st=new AtomicReference<>("failed");
        new Handler(Looper.getMainLooper()).post(()->{
            try{
                ClipboardManager cm=context.getSystemService(ClipboardManager.class);
                if(cm==null){st.set("unavailable");return;}
                cm.setPrimaryClip(ClipData.newPlainText("phone-life",text));
                st.set("completed");
            }catch(RuntimeException e){st.set("failed");}
            finally{latch.countDown();}
        });
        if(!latch.await(3000L,TimeUnit.MILLISECONDS))return status("timeout");
        return status(st.get());
    }
    private static JSONObject clipboardGet(Context context)throws Exception {
        CountDownLatch latch=new CountDownLatch(1);
        AtomicReference<String> st=new AtomicReference<>("failed");
        AtomicReference<String> textRef=new AtomicReference<>("");
        AtomicReference<Boolean> hasClipRef=new AtomicReference<>(false);
        new Handler(Looper.getMainLooper()).post(()->{
            try{
                ClipboardManager cm=context.getSystemService(ClipboardManager.class);
                if(cm==null){st.set("unavailable");return;}
                ClipData clip=cm.getPrimaryClip();
                if(clip!=null && clip.getItemCount()>0){
                    CharSequence cs=clip.getItemAt(0).coerceToText(context);
                    String val=cs==null?"":cs.toString();
                    if(val.length()>8192)val=val.substring(0,8192);
                    textRef.set(val);
                    hasClipRef.set(!val.isEmpty());
                }
                st.set("completed");
            }catch(RuntimeException e){st.set("failed");}
            finally{latch.countDown();}
        });
        if(!latch.await(3000L,TimeUnit.MILLISECONDS))return status("timeout");
        return status(st.get()).put("text",textRef.get()).put("hasClip",hasClipRef.get());
    }
    private static JSONObject failure(String method,String id,String reason){
        if(!"ui_click".equals(method) && !"ui_cancel".equals(method))return status(reason);
        try{return receipt(id,UiActionSession.refusal(reason));}catch(JSONException impossible){throw new AssertionError(impossible);}
    }
    static JSONObject receipt(String id,UiActionSession.Reply reply)throws JSONException {
        String evidence=!reply.attempted?"NOT_DISPATCHED":reply.acknowledged?"ACKNOWLEDGED_OUTCOME_UNKNOWN":"DISPATCH_OUTCOME_UNKNOWN";
        return status(reply.status).put("requestId",id).put("stage",reply.stage).put("evidenceStage",evidence).put("attempted",reply.attempted)
            .put("cancelled","cancelled".equals(reply.status)).put("dispatched",reply.dispatched==null?JSONObject.NULL:reply.dispatched)
            .put("acknowledged",reply.acknowledged).put("ack",reply.acknowledged).put("verified",false).put("deliveryVerified",false);
    }
    private static JSONObject deviceSenses(Context context)throws Exception {
        JSONObject out=status("completed");
        AudioManager audio=context.getSystemService(AudioManager.class);
        if(audio!=null){
            int vol=audio.getStreamVolume(AudioManager.STREAM_MUSIC);
            int maxVol=audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            boolean muted=audio.isStreamMute(AudioManager.STREAM_MUSIC) || vol==0;
            out.put("mediaVolume",vol).put("mediaMaxVolume",maxVol).put("mediaMuted",muted).put("musicActive",audio.isMusicActive());
            String output="speaker";
            try{
                AudioDeviceInfo[] devs=audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                for(AudioDeviceInfo d:devs){
                    int t=d.getType();
                    if(t==AudioDeviceInfo.TYPE_BLUETOOTH_A2DP||t==AudioDeviceInfo.TYPE_BLUETOOTH_SCO||t==AudioDeviceInfo.TYPE_BLE_HEADSET){output="bluetooth";break;}
                    if(t==AudioDeviceInfo.TYPE_WIRED_HEADSET||t==AudioDeviceInfo.TYPE_WIRED_HEADPHONES){output="wired_headset";}
                    else if((t==AudioDeviceInfo.TYPE_USB_HEADSET||t==AudioDeviceInfo.TYPE_USB_DEVICE)&&"speaker".equals(output)){output="usb";}
                }
            }catch(RuntimeException ignored){}
            out.put("audioOutput",output);
            try{
                out.put("activePlaybackCount",audio.getActivePlaybackConfigurations().size());
            }catch(RuntimeException ignored){}
        }
        Intent bat=context.registerReceiver(null,new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if(bat!=null){
            int level=bat.getIntExtra(BatteryManager.EXTRA_LEVEL,-1);
            int scale=bat.getIntExtra(BatteryManager.EXTRA_SCALE,100);
            int temp=bat.getIntExtra(BatteryManager.EXTRA_TEMPERATURE,-1);
            int plugged=bat.getIntExtra(BatteryManager.EXTRA_PLUGGED,0);
            int statusVal=bat.getIntExtra(BatteryManager.EXTRA_STATUS,-1);
            boolean charging=plugged!=0||statusVal==BatteryManager.BATTERY_STATUS_CHARGING||statusVal==BatteryManager.BATTERY_STATUS_FULL;
            String plugType=plugged==BatteryManager.BATTERY_PLUGGED_AC?"ac":plugged==BatteryManager.BATTERY_PLUGGED_USB?"usb":plugged==BatteryManager.BATTERY_PLUGGED_WIRELESS?"wireless":"none";
            if(level>=0 && scale>0)out.put("battery",Math.round(level*100f/scale));
            if(temp>0)out.put("temperature",temp/10.0);
            out.put("charging",charging).put("plugType",plugType);
        }
        int orient=context.getResources().getConfiguration().orientation;
        out.put("orientation",orient==Configuration.ORIENTATION_LANDSCAPE?"landscape":"portrait");
        try{
            WindowManager wm=context.getSystemService(WindowManager.class);
            int rot=wm!=null && wm.getDefaultDisplay()!=null?wm.getDefaultDisplay().getRotation():Surface.ROTATION_0;
            out.put("rotation",rot*90);
        }catch(RuntimeException ignored){}
        return out;
    }
    /** Pure PackageManager + AccessibilityManager + connected service memory. No preferences/DB/audio init. */
    private static JSONObject capabilities(Context context)throws Exception {
        PackageInfo pkg=context.getPackageManager().getPackageInfo(context.getPackageName(),0);
        AccessibilityManager manager=context.getSystemService(AccessibilityManager.class);
        ComponentName expected=new ComponentName(context,PhoneLifeAccessibilityService.class);
        AccessibilityServiceInfo installed=null;boolean enabled=false;
        if(manager!=null){
            for(AccessibilityServiceInfo info:manager.getInstalledAccessibilityServiceList())if(matches(info,expected))installed=info;
            for(AccessibilityServiceInfo info:manager.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK))if(matches(info,expected))enabled=true;
        }
        PhoneLifeAccessibilityService live=PhoneLifeAccessibilityService.connected();
        AccessibilityServiceInfo actual=live==null?null:live.getServiceInfo();
        int declared=installed==null?0:installed.getCapabilities(),connected=actual==null?0:actual.getCapabilities();
        boolean content=(declared&AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT)!=0;
        boolean gestures=(declared&AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES)!=0;
        boolean screenshot=Build.VERSION.SDK_INT>=30 && (declared&AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT)!=0;
        JSONObject caps=new JSONObject().put("retrieveWindowContent",content).put("interactiveWindows",installed!=null && (installed.flags&AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS)!=0)
            .put("gestures",gestures).put("screenshot",screenshot);
        JSONObject available=new JSONObject().put("retrieveWindowContent",live!=null && (connected&AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT)!=0)
            .put("interactiveWindows",actual!=null && (actual.flags&AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS)!=0)
            .put("gestures",live!=null && (connected&AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES)!=0)
            .put("screenshot",Build.VERSION.SDK_INT>=30 && live!=null && (connected&AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT)!=0);
        return status("completed").put("package",pkg.packageName).put("versionName",pkg.versionName).put("versionCode",Build.VERSION.SDK_INT>=28?pkg.getLongVersionCode():pkg.versionCode)
            .put("sdk",Build.VERSION.SDK_INT).put("build",Build.DISPLAY).put("serviceComponent",expected.flattenToString())
            .put("installed",installed!=null).put("enabled",enabled).put("connected",live!=null).put("capabilities",caps).put("available",available)
            .put("screenshotStatus",Build.VERSION.SDK_INT<30?"unsupported-api":"accessibility-fallback-adb-primary");
    }
    private static boolean matches(AccessibilityServiceInfo info,ComponentName expected){
        android.content.pm.ServiceInfo service=info.getResolveInfo().serviceInfo;
        return expected.getPackageName().equals(service.packageName) && expected.getClassName().equals(service.name);
    }
    static String string(JSONObject obj,String name)throws JSONException{Object value=obj.get(name);if(!(value instanceof String)||((String)value).isEmpty()||((String)value).length()>255)throw new IllegalArgumentException(name);return (String)value;}
    static long number(JSONObject obj,String name)throws JSONException{Object value=obj.get(name);if(!(value instanceof Number))throw new IllegalArgumentException(name);double number=((Number)value).doubleValue();if(!Double.isFinite(number)||number!=Math.rint(number)||Math.abs(number)>9007199254740991d)throw new IllegalArgumentException(name);return ((Number)value).longValue();}
    static int integer(JSONObject obj,String name)throws JSONException{long value=number(obj,name);if(value<Integer.MIN_VALUE||value>Integer.MAX_VALUE)throw new IllegalArgumentException(name);return (int)value;}
}
