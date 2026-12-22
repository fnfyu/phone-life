package com.dsh.phonelife.voice;

import android.accessibilityservice.AccessibilityService;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.time.Instant;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** Optional API30+ fallback only. One short-lived RAM PNG, no MediaProjection/audio or files. */
final class UiScreenshot {
    private static final int MAX_BYTES=8*1024*1024,MAX_CHUNK=128*1024;
    private static byte[] bytes;private static String captureId;private static long expires;
    private static final AtomicBoolean capturing=new AtomicBoolean();
    static synchronized void clear(){bytes=null;captureId=null;expires=0;}
    private static synchronized void store(String id,byte[] data){clear();bytes=data;captureId=id;expires=SystemClock.elapsedRealtime()+15000;}
    static synchronized JSONObject read(JSONObject request)throws JSONException {
        String id=UiBridge.string(request,"captureId");int offset=UiBridge.integer(request,"offset"),count=UiBridge.integer(request,"count");
        if(bytes!=null && SystemClock.elapsedRealtime()>=expires)clear();
        if(!id.equals(captureId)||bytes==null)return UiBridge.status("capture-expired");
        if(offset<0 || offset>bytes.length || count<1 || count>MAX_CHUNK)return UiBridge.status("invalid-range");
        int end=Math.min(bytes.length,offset+count),total=bytes.length;
        JSONObject out=UiBridge.status("completed").put("captureId",id).put("offset",offset).put("nextOffset",end).put("bytes",total)
            .put("eof",end==total).put("base64",Base64.encodeToString(Arrays.copyOfRange(bytes,offset,end),Base64.NO_WRAP));
        if(end==total)clear();return out;
    }
    static JSONObject capture(PhoneLifeAccessibilityService service,String observation,int displayId)throws JSONException {
        if(!capturing.compareAndSet(false,true))return UiBridge.status("screenshot-busy").put("observationId",observation);
        try{return captureInternal(service,observation,displayId);}finally{capturing.set(false);}
    }
    private static JSONObject captureInternal(PhoneLifeAccessibilityService service,String observation,int displayId)throws JSONException {
        if(Build.VERSION.SDK_INT<30)return UiBridge.status("unsupported-api").put("observationId",observation);
        if(displayId<0)return UiBridge.status("invalid-display");
        CountDownLatch done=new CountDownLatch(1);AtomicBoolean abandoned=new AtomicBoolean();AtomicReference<JSONObject> result=new AtomicReference<>();
        long start=SystemClock.elapsedRealtime();String id=UUID.randomUUID().toString();
        clear();
        service.main().post(()->{
            if(abandoned.get())return;
            if(PhoneLifeAccessibilityService.connected()!=service){result.set(UiBridge.status("accessibility-disconnected"));done.countDown();return;}
            try{
                service.takeScreenshot(displayId,service.getMainExecutor(),new AccessibilityService.TakeScreenshotCallback(){
                    @Override public void onSuccess(AccessibilityService.ScreenshotResult screenshot){
                        HardwareBuffer buffer=screenshot.getHardwareBuffer();Bitmap hardware=null,software=null;
                        try{
                            if(abandoned.get() || PhoneLifeAccessibilityService.connected()!=service)return;
                            if((long)buffer.getWidth()*buffer.getHeight()>12000000L)throw new IllegalStateException("capture-too-large");
                            hardware=Bitmap.wrapHardwareBuffer(buffer,screenshot.getColorSpace());
                            if(hardware==null)throw new IllegalStateException("bitmap-unavailable");
                            software=hardware.copy(Bitmap.Config.ARGB_8888,false);
                            BoundedBytes encoded=new BoundedBytes();
                            if(!software.compress(Bitmap.CompressFormat.PNG,100,encoded))throw new IllegalStateException("encode-failed");
                            JSONObject out=UiBridge.status("completed").put("observationId",observation).put("captureId",id).put("source","accessibility")
                                .put("displayId",displayId).put("width",software.getWidth()).put("height",software.getHeight()).put("bytes",encoded.size())
                                .put("mime","image/png").put("maxChunkBytes",MAX_CHUNK).put("capturedAt",Instant.now().toString())
                                .put("capturedElapsedMs",SystemClock.elapsedRealtime()).put("systemScreenshotTimestampMs",screenshot.getTimestamp()).put("elapsedMs",SystemClock.elapsedRealtime()-start)
                                .put("secureEvidence","unknown").put("secureWindow",JSONObject.NULL).put("systemCaptureAllowed",true);
                            synchronized(abandoned){if(!abandoned.get() && PhoneLifeAccessibilityService.connected()==service){store(id,encoded.toByteArray());result.set(out);}}
                            service.main().postDelayed(()->{synchronized(UiScreenshot.class){if(id.equals(captureId))clear();}},15000);
                        }catch(RuntimeException|JSONException failure){result.set(UiBridge.status("screenshot-error"));}
                        finally{if(software!=null)software.recycle();if(hardware!=null)hardware.recycle();buffer.close();done.countDown();}
                    }
                    @Override public void onFailure(int code){
                        try{result.set(UiBridge.status(code==AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW?"secure-window":"screenshot-error")
                            .put("systemErrorCode",code).put("secureWindow",code==AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW?true:JSONObject.NULL)
                            .put("secureEvidence",code==AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW?"system":"unknown"));}
                        catch(JSONException impossible){throw new AssertionError(impossible);}finally{done.countDown();}
                    }
                });
            }catch(RuntimeException unavailable){result.set(UiBridge.status("screenshot-unavailable"));done.countDown();}
        });
        try{if(!done.await(5000,TimeUnit.MILLISECONDS)){synchronized(abandoned){abandoned.set(true);clear();}return UiBridge.status("screenshot-timeout").put("observationId",observation);}}
        catch(InterruptedException interrupted){Thread.currentThread().interrupt();synchronized(abandoned){abandoned.set(true);clear();}return UiBridge.status("screenshot-timeout");}
        JSONObject value=result.get();return value==null?UiBridge.status("screenshot-unavailable"):value.put("observationId",observation);
    }
    private static final class BoundedBytes extends ByteArrayOutputStream {
        @Override public synchronized void write(int value){if(count>=MAX_BYTES)throw new IllegalStateException("capture-too-large");super.write(value);}
        @Override public synchronized void write(byte[] data,int offset,int length){if(length>MAX_BYTES-count)throw new IllegalStateException("capture-too-large");super.write(data,offset,length);}
    }
}
