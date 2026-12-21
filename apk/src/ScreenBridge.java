package com.qingliao.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.webkit.JavascriptInterface;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/**
 * 轻聊原生屏幕共享：WebView 没有 getDisplayMedia，这里用 MediaProjection 抓屏，
 * 压缩成 JPEG 后通过 JS 桥回传给网页，网页再走房间信令转发给对端显示。
 * 仅共享画面，不含系统音频（系统音频需另做 AudioPlaybackCapture）。
 */
public class ScreenBridge {

    private final Activity activity;
    private MediaProjectionManager mpm;
    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread thread;
    private Handler handler;
    private volatile boolean running = false;

    // 抓屏分辨率与压缩参数
    private static final int TARGET_WIDTH = 540;   // 降分辨率控制带宽
    private static final int JPEG_QUALITY = 55;
    private static final int FRAME_INTERVAL_MS = 150; // ~6.6fps

    ScreenBridge(Activity a) { this.activity = a; }

    /** 发起屏幕采集（会弹系统授权框），结果经 MainActivity.onActivityResult 回传 */
    @JavascriptInterface
    public void startScreenShare() {
        try {
            mpm = (MediaProjectionManager) activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) { evalJs("window.__qlScreenError && window.__qlScreenError('no-service')"); return; }
            Intent intent = mpm.createScreenCaptureIntent();
            activity.startActivityForResult(intent, MainActivity.REQ_SCREEN);
        } catch (Exception e) {
            evalJs("window.__qlScreenError && window.__qlScreenError('" + safe(e.getMessage()) + "')");
        }
    }

    /** 授权结果回调（MainActivity.onActivityResult 转发到这里） */
    public void onResult(int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null) {
            evalJs("window.__qlScreenError && window.__qlScreenError('denied')");
            return;
        }
        try {
            projection = mpm.getMediaProjection(resultCode, data);
            DisplayMetrics dm = new DisplayMetrics();
            activity.getWindowManager().getDefaultDisplay().getRealMetrics(dm);
            int density = dm.densityDpi;
            int w = Math.max(1, dm.widthPixels);
            int h = Math.max(1, dm.heightPixels);
            int targetW = Math.min(TARGET_WIDTH, w);
            int width = targetW;
            int height = Math.max(1, h * targetW / w);
            imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2);
            virtualDisplay = projection.createVirtualDisplay("ql-screen", width, height, density,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, imageReader.getSurface(), null, null);
            running = true;
            thread = new HandlerThread("ql-screen");
            thread.start();
            handler = new Handler(thread.getLooper());
            handler.post(captureLoop);
            evalJs("window.__qlScreenState && window.__qlScreenState('started')");
        } catch (Exception e) {
            running = false;
            evalJs("window.__qlScreenError && window.__qlScreenError('" + safe(e.getMessage()) + "')");
        }
    }

    @JavascriptInterface
    public void stopScreenShare() {
        running = false;
        try { if (virtualDisplay != null) virtualDisplay.release(); } catch (Exception e) {}
        try { if (imageReader != null) imageReader.close(); } catch (Exception e) {}
        try { if (projection != null) projection.stop(); } catch (Exception e) {}
        virtualDisplay = null; imageReader = null; projection = null; mpm = null;
        if (thread != null) { thread.quitSafely(); thread = null; handler = null; }
        evalJs("window.__qlScreenState && window.__qlScreenState('stopped')");
    }

    private final Runnable captureLoop = new Runnable() {
        @Override public void run() {
            if (!running) return;
            try {
                Image image = imageReader.acquireLatestImage();
                if (image != null) {
                    try {
                        Bitmap bmp = imageToBitmap(image);
                        ByteArrayOutputStream bos = new ByteArrayOutputStream();
                        bmp.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, bos);
                        bmp.recycle();
                        String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                        evalJs("window.__qlScreenFrame && window.__qlScreenFrame('" + b64 + "')");
                    } finally { image.close(); }
                }
            } catch (Exception e) {}
            if (running && handler != null) handler.postDelayed(this, FRAME_INTERVAL_MS);
        }
    };

    private Bitmap imageToBitmap(Image image) {
        Image.Plane plane = image.getPlanes()[0];
        ByteBuffer buffer = plane.getBuffer();
        int pixelStride = plane.getPixelStride();
        int rowStride = plane.getRowStride();
        int rowPadding = rowStride - pixelStride * image.getWidth();
        int bw = image.getWidth() + rowPadding / pixelStride;
        Bitmap bitmap = Bitmap.createBitmap(bw, image.getHeight(), Bitmap.Config.ARGB_8888);
        bitmap.copyPixelsFromBuffer(buffer);
        if (bw != image.getWidth()) {
            Bitmap cropped = Bitmap.createBitmap(bitmap, 0, 0, image.getWidth(), image.getHeight());
            bitmap.recycle();
            return cropped;
        }
        return bitmap;
    }

    private String safe(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ").replace("\r", " ");
    }

    private void evalJs(final String js) {
        activity.runOnUiThread(new Runnable() {
            @Override public void run() {
                if (activity instanceof MainActivity) ((MainActivity) activity).evalJs(js);
            }
        });
    }
}
