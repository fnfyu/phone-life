package com.dsh.phonelife.voice;

import android.graphics.Rect;
import android.hardware.display.VirtualDisplay;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;
import android.view.Surface;
import org.json.JSONObject;
import java.io.BufferedOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;

/**
 * Shell-privileged hardware H.264 screen stream daemon launched via `app_process`
 * directly from the installed PhoneLife APK.
 *
 * Design invariants:
 * - Never requests `secure=true` virtual display flags; Android OS FLAG_SECURE protection
 *   remains strictly enforced by SurfaceFlinger.
 * - Hardware encoder + Surface input is naturally adaptive: static screens produce zero
 *   frames (with a bounded 2s repeat heartbeat), while scrolls/animations ramp up to maxFps.
 * - Framed binary output on stdout: magic "PLVS" (4B) + type (1B) + ptsUs (8B) + len (4B) + data.
 */
public final class ScreenStreamDaemon {
    private static final byte[] MAGIC = new byte[]{'P', 'L', 'V', 'S'};
    private static final byte TYPE_CONFIG = 1;
    private static final byte TYPE_KEYFRAME = 2;
    private static final byte TYPE_FRAME = 3;
    private static final byte TYPE_PURGE = 4;
    private static final byte TYPE_META = 5;

    private static final class DisplayMetricsInfo {
        final int width;
        final int height;
        final int rotation;
        DisplayMetricsInfo(int width, int height, int rotation) {
            this.width = width;
            this.height = height;
            this.rotation = rotation;
        }
    }

    private interface DisplayMirror extends AutoCloseable {
        @Override void close();
    }

    public static void main(String[] args) {
        int maxWidth = 540;
        int fps = 15;
        int bitrate = 1_500_000;
        int iFrameInterval = 2;
        for (int i = 0; i < args.length; i++) {
            if ("--max-width".equals(args[i]) && i + 1 < args.length) {
                maxWidth = clamp(Integer.parseInt(args[++i]), 240, 1440);
            } else if ("--fps".equals(args[i]) && i + 1 < args.length) {
                fps = clamp(Integer.parseInt(args[++i]), 2, 30);
            } else if ("--bitrate".equals(args[i]) && i + 1 < args.length) {
                bitrate = clamp(Integer.parseInt(args[++i]), 300_000, 8_000_000);
            }
        }
        try {
            run(maxWidth, fps, bitrate, iFrameInterval);
        } catch (Throwable t) {
            System.err.println("SCREEN_STREAM_ERROR:" + t.getClass().getSimpleName() + ":" + t.getMessage());
            System.exit(2);
        }
    }

    private static int clamp(int v, int min, int max) {
        return Math.max(min, Math.min(max, v));
    }

    private static int align16(int v) {
        return Math.max(16, (v / 16) * 16);
    }

    private static void run(int maxWidth, int fps, int bitrate, int iFrameInterval) throws Exception {
        DisplayMetricsInfo info = readDisplayInfo();
        int encWidth = info.width;
        int encHeight = info.height;
        if (encWidth > maxWidth) {
            encHeight = Math.max(16, (int) Math.round((double) encHeight * maxWidth / encWidth));
            encWidth = maxWidth;
        }
        encWidth = align16(encWidth);
        encHeight = align16(encHeight);

        MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, encWidth, encHeight);
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
        format.setInteger(MediaFormat.KEY_BIT_RATE, bitrate);
        format.setInteger(MediaFormat.KEY_FRAME_RATE, fps);
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, iFrameInterval);
        // Adaptive idle behavior: static screens do not push frames until change,
        // with a 2-second heartbeat repeat so host knows stream is alive.
        format.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 2_000_000L);
        if (Build.VERSION.SDK_INT >= 29) {
            format.setFloat("max-fps-to-encoder", (float) fps);
        }

        MediaCodec codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        Surface inputSurface = null;
        DisplayMirror mirror = null;
        DataOutputStream out = new DataOutputStream(new BufferedOutputStream(System.out, 65536));
        try {
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            inputSurface = codec.createInputSurface();
            mirror = createDisplayMirror(info.width, info.height, encWidth, encHeight, inputSurface);
            codec.start();

            JSONObject meta = new JSONObject()
                .put("width", encWidth)
                .put("height", encHeight)
                .put("deviceWidth", info.width)
                .put("deviceHeight", info.height)
                .put("rotation", info.rotation)
                .put("fps", fps)
                .put("uptimeMs", SystemClock.elapsedRealtime());
            writePacket(out, TYPE_META, 0L, meta.toString().getBytes(StandardCharsets.UTF_8));
            out.flush();

            MediaCodec.BufferInfo bufferInfo = new MediaCodec.BufferInfo();
            while (true) {
                int outputIndex = codec.dequeueOutputBuffer(bufferInfo, 250_000L);
                if (outputIndex == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    continue;
                }
                if (outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    continue;
                }
                if (outputIndex < 0) {
                    continue;
                }
                try {
                    ByteBuffer buf = codec.getOutputBuffer(outputIndex);
                    if (buf != null && bufferInfo.size > 0) {
                        byte[] payload = new byte[bufferInfo.size];
                        buf.position(bufferInfo.offset);
                        buf.limit(bufferInfo.offset + bufferInfo.size);
                        buf.get(payload);
                        byte type;
                        if ((bufferInfo.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
                            type = TYPE_CONFIG;
                        } else if ((bufferInfo.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0) {
                            type = TYPE_KEYFRAME;
                        } else {
                            type = TYPE_FRAME;
                        }
                        writePacket(out, type, bufferInfo.presentationTimeUs, payload);
                        out.flush();
                    }
                } finally {
                    codec.releaseOutputBuffer(outputIndex, false);
                }
                if ((bufferInfo.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                    break;
                }
            }
        } catch (IOException brokenPipe) {
            // Host closed stream; exit cleanly.
        } finally {
            try { codec.stop(); } catch (Throwable ignored) {}
            try { codec.release(); } catch (Throwable ignored) {}
            if (mirror != null) {
                try { mirror.close(); } catch (Throwable ignored) {}
            }
            if (inputSurface != null) {
                try { inputSurface.release(); } catch (Throwable ignored) {}
            }
        }
    }

    private static void writePacket(DataOutputStream out, byte type, long ptsUs, byte[] payload) throws IOException {
        out.write(MAGIC);
        out.writeByte(type);
        out.writeLong(ptsUs);
        out.writeInt(payload.length);
        out.write(payload);
    }

    private static DisplayMetricsInfo readDisplayInfo() throws Exception {
        Class<?> dmgClass = Class.forName("android.hardware.display.DisplayManagerGlobal");
        Object dmg = dmgClass.getDeclaredMethod("getInstance").invoke(null);
        Object info = dmgClass.getMethod("getDisplayInfo", int.class).invoke(dmg, 0);
        if (info == null) throw new IllegalStateException("DISPLAY_INFO_UNAVAILABLE");
        Field wField = info.getClass().getField("logicalWidth");
        Field hField = info.getClass().getField("logicalHeight");
        Field rField = info.getClass().getField("rotation");
        int w = wField.getInt(info);
        int h = hField.getInt(info);
        int r = rField.getInt(info);
        if (w <= 0 || h <= 0) throw new IllegalStateException("DISPLAY_SIZE_INVALID");
        return new DisplayMetricsInfo(w, h, r);
    }

    private static DisplayMirror createDisplayMirror(
        int deviceW,
        int deviceH,
        int encW,
        int encH,
        Surface surface
    ) throws Exception {
        // Android 14+ (API 34+): prefer DisplayManager.createVirtualDisplay with AUTO_MIRROR
        // (never sets SECURE flag so FLAG_SECURE windows stay blacked out by SurfaceFlinger).
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                return createViaVirtualDisplay(encW, encH, surface);
            } catch (Throwable ignored) {
                // Fall through to SurfaceControl path if OEM hides VirtualDisplay method.
            }
        }
        return createViaSurfaceControl(deviceW, deviceH, encW, encH, surface);
    }

    private static DisplayMirror createViaVirtualDisplay(int encW, int encH, Surface surface) throws Exception {
        Class<?> dmClass = Class.forName("android.hardware.display.DisplayManager");
        // Hidden static method: DisplayManager.createVirtualDisplay(String name, int width, int height, int displayIdToMirror, Surface surface)
        Method method = dmClass.getMethod(
            "createVirtualDisplay",
            String.class,
            int.class,
            int.class,
            int.class,
            Surface.class
        );
        VirtualDisplay vd = (VirtualDisplay) method.invoke(null, "phonelife-eye", encW, encH, 0, surface);
        if (vd == null) throw new IllegalStateException("VIRTUAL_DISPLAY_NULL");
        return vd::release;
    }

    private static DisplayMirror createViaSurfaceControl(
        int deviceW,
        int deviceH,
        int encW,
        int encH,
        Surface surface
    ) throws Exception {
        Class<?> scClass = Class.forName("android.view.SurfaceControl");
        // secure = false strictly preserves Android FLAG_SECURE protection.
        Method createDisplay = scClass.getMethod("createDisplay", String.class, boolean.class);
        IBinder display = (IBinder) createDisplay.invoke(null, "phonelife-eye", false);
        if (display == null) throw new IllegalStateException("SURFACE_CONTROL_DISPLAY_NULL");

        Method openTx = scClass.getMethod("openTransaction");
        Method closeTx = scClass.getMethod("closeTransaction");
        Method setSurface = scClass.getMethod("setDisplaySurface", IBinder.class, Surface.class);
        Method setProj = scClass.getMethod(
            "setDisplayProjection",
            IBinder.class,
            int.class,
            Rect.class,
            Rect.class
        );
        Method setLayerStack = scClass.getMethod("setDisplayLayerStack", IBinder.class, int.class);
        Method destroyDisplay = scClass.getMethod("destroyDisplay", IBinder.class);

        openTx.invoke(null);
        try {
            setSurface.invoke(null, display, surface);
            setProj.invoke(
                null,
                display,
                0,
                new Rect(0, 0, deviceW, deviceH),
                new Rect(0, 0, encW, encH)
            );
            setLayerStack.invoke(null, display, 0);
        } finally {
            closeTx.invoke(null);
        }
        return () -> {
            try {
                destroyDisplay.invoke(null, display);
            } catch (Throwable ignored) {}
        };
    }
}
