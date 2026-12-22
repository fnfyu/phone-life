package com.dsh.phonelife.voice;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.view.accessibility.AccessibilityManager;
import org.json.JSONException;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** Fixed read/click surface. Called only after the provider's shell UID / manifest INJECT_EVENTS gate. */
final class UiBridge {
    static boolean handles(String method){return "ui_capabilities".equals(method)||"ui_snapshot".equals(method)||"ui_click".equals(method)
        ||"ui_cancel".equals(method)||"ui_screenshot".equals(method)||"ui_screenshot_read".equals(method)||"ui_socket_info".equals(method);}
    static JSONObject status(String status){try{return new JSONObject().put("status",status).put("uiProtocolVersion",1);}catch(JSONException impossible){throw new AssertionError(impossible);}}
    static Bundle envelope(JSONObject data){Bundle out=new Bundle();out.putString("result_b64",Base64.encodeToString(data.toString().getBytes(StandardCharsets.UTF_8),Base64.URL_SAFE|Base64.NO_WRAP));return out;}
    static Bundle call(Context context,String method,String arg){
        try{
            if(arg!=null && arg.length()>16384)return envelope(failure(method,"","invalid-request"));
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
            if("ui_socket_info".equals(method))return UiLocalSocketServer.ensureStarted(context);
            if("ui_screenshot_read".equals(method))return UiScreenshot.read(req);
            PhoneLifeAccessibilityService service=PhoneLifeAccessibilityService.connected();
            if(service==null)return failure(method,requestId,"accessibility-disconnected");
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
