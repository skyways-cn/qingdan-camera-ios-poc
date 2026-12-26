package com.gcxc.pro;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.database.Cursor;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.BridgeWebViewClient;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 主 Activity。
 *
 * 相机通道：WebView 原生 addJavascriptInterface 暴露 window.GcNative，由本 Activity
 * 统一负责：
 *  1) 运行时相机权限（registerForActivityResult + RequestPermission），
 *     含 shouldShowRequestPermissionRationale 判断与“去设置”AlertDialog；
 *  2) 启动应用内 CameraActivity（CameraX 预览+快门）；
 *  3) CameraActivity 不可用/失败时，用 ActivityResultContracts.TakePicture + FileProvider
 *     content:// URI 调系统相机兜底（显式授予读写 URI 权限，try-catch 捕获 ActivityNotFoundException）；
 *  4) 相册选择（ACTION_GET_CONTENT，无需存储权限）；
 *  5) 媒体权限（Android 13+ READ_MEDIA_IMAGES/VIDEO，低版本 READ_EXTERNAL_STORAGE）；
 *  6) WebChromeClient.onPermissionRequest：网页申请摄像头/麦克风时同步申请系统权限并 grant。
 *
 * 结果统一经 window.__gcNativeResult(id, payload) 回传 JS。
 */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "GcNative";
    private static final String PREFS = "gc_native_prefs";
    private static final String KEY_CAMERA_ASKED = "camera_perm_asked";
    private static final String KEY_DRAWING_VIEWER_PKG = "drawing_viewer_pkg";

    private WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private volatile String pendingCameraId = null;
    private volatile String pendingGalleryId = null;
    private volatile String pendingPermissionId = null;
    private volatile String pendingMediaId = null;
    private volatile String pendingLocationId = null;
    private volatile boolean pendingLocationAsPermission = false;
    private volatile boolean systemFallbackTried = false;
    private volatile File takePictureFile = null;
    private volatile PermissionRequest pendingWebPermission = null;

    // 保存图片到系统相册（Android 9 及以下需申请 WRITE_EXTERNAL_STORAGE）
    private volatile String pendingGallerySaveId = null;
    private volatile String pendingGallerySaveData = null;
    private volatile String pendingGallerySaveName = null;
    private ActivityResultLauncher<String> writeStorageLauncher;

    // 外部打开文件（微信 / QQ「用其他应用打开」）：待网页读取的文件信息 JSON {name,mime,size,path}
    private volatile String pendingIncomingJson = null;
    private static final long MAX_INCOMING_BYTES = 300L * 1024 * 1024;

    // 沉浸式全屏安全区（刘海/挖孔、手势导航条、输入法）
    private volatile String safeAreaJson = "{\"top\":0,\"bottom\":0,\"left\":0,\"right\":0}";
    private int lastImeBottomPx = -1;
    private int lastWebPadBottom = -1;

    // 单次定位会话（LocationManager + 超时兜底）
    private String activeLocationId = null;
    private LocationManager activeLocationManager = null;
    private LocationListener activeLocationListener = null;
    private Runnable activeLocationTimeout = null;
    private Location locationFallback = null;

    // 相机权限申请
    private ActivityResultLauncher<String> cameraPermissionLauncher;
    // 媒体权限（相机+相册）多权限申请（首次引导同时申请定位权限）
    private ActivityResultLauncher<String[]> mediaPermissionLauncher;
    // 定位权限申请
    private ActivityResultLauncher<String[]> locationPermissionLauncher;
    // 网页 WebChromeClient 的媒体捕获请求
    private ActivityResultLauncher<String[]> webPermissionLauncher;
    // 应用内 CameraActivity
    private ActivityResultLauncher<Intent> cameraLauncher;
    // 系统相机兜底（FileProvider content:// + TakePicture）
    private ActivityResultLauncher<Uri> takePictureLauncher;
    // 相册选择
    private ActivityResultLauncher<Intent> galleryLauncher;

    /** 系统相机兜底：在 TakePicture 基础上显式加读写 URI 授权标志 */
    private static class GrantFlagsTakePicture extends ActivityResultContracts.TakePicture {
        @Override
        public Intent createIntent(Context context, Uri input) {
            Intent intent = super.createIntent(context, input);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            return intent;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        try {
            webView = getBridge().getWebView();
        } catch (Throwable t) {
            Log.e(TAG, "getWebView failed", t);
        }
        installRenderProcessGuard();

        // ---------- 1) 相机权限申请回调 ----------
        cameraPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                granted -> {
                    // 申请过就记录，用于下次判断“不再询问”
                    setCameraAsked(true);

                    if (pendingPermissionId != null) {
                        String pid = pendingPermissionId;
                        pendingPermissionId = null;
                        try {
                            JSONObject p = new JSONObject();
                            p.put("ok", true);
                            p.put("granted", granted);
                            deliver(pid, p);
                        } catch (Throwable ignored) {
                        }
                        if (!granted && !shouldShowCameraRationale()) {
                            showNeedCameraPermissionDialog();
                        }
                    }

                    if (pendingCameraId != null) {
                        String id = pendingCameraId;
                        if (granted) {
                            launchCameraActivity();
                        } else {
                            pendingCameraId = null;
                            // denied 后 shouldShowRequestPermissionRationale == false 说明用户勾选了“不再询问”/永久拒绝
                            boolean permanentlyDenied = !shouldShowCameraRationale();
                            deliverError(id, "PERMISSION_DENIED",
                                    "未授予相机权限，无法拍照。请点击“打开权限设置”或在系统设置中开启相机权限后重试");
                            if (permanentlyDenied) showNeedCameraPermissionDialog();
                        }
                    }
                });

        // ---------- 1.1) 写外部存储权限（仅 Android 9 及以下保存相册需要） ----------
        writeStorageLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                granted -> {
                    String id = pendingGallerySaveId;
                    String data = pendingGallerySaveData;
                    String name = pendingGallerySaveName;
                    pendingGallerySaveId = null;
                    pendingGallerySaveData = null;
                    pendingGallerySaveName = null;
                    if (id == null) return;
                    if (granted) {
                        startSaveImageToGallery(id, data, name);
                    } else {
                        deliverError(id, "PERMISSION_DENIED", "未授予存储权限，无法保存图片到相册；请在系统设置中允许存储权限后重试");
                    }
                });

        // ---------- 2) 媒体权限（相机+相册+定位）多权限回调 ----------
        mediaPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(),
                result -> {
                    String id = pendingMediaId;
                    pendingMediaId = null;
                    if (id == null) return;
                    try {
                        boolean cameraOk = isGranted(result, Manifest.permission.CAMERA);
                        boolean mediaOk = true;
                        boolean anyMediaRequested = false;
                        for (Map.Entry<String, Boolean> e : result.entrySet()) {
                            String perm = e.getKey();
                            if (!(Manifest.permission.READ_MEDIA_IMAGES.equals(perm)
                                    || Manifest.permission.READ_MEDIA_VIDEO.equals(perm)
                                    || Manifest.permission.READ_EXTERNAL_STORAGE.equals(perm))) continue;
                            anyMediaRequested = true;
                            if (!Boolean.TRUE.equals(e.getValue())) mediaOk = false;
                        }
                        if (!anyMediaRequested) mediaOk = true;
                        boolean locationOk = true;
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                            boolean fine = isGranted(result, Manifest.permission.ACCESS_FINE_LOCATION);
                            boolean coarse = isGranted(result, Manifest.permission.ACCESS_COARSE_LOCATION);
                            locationOk = fine || coarse || hasLocationPermission();
                        }
                        JSONObject p = new JSONObject();
                        p.put("ok", true);
                        p.put("granted", cameraOk);
                        p.put("cameraGranted", cameraOk);
                        p.put("mediaGranted", mediaOk);
                        p.put("locationGranted", locationOk);
                        deliver(id, p);
                    } catch (Throwable t) {
                        deliverError(id, "PERMISSION_ERROR", "读取权限结果失败：" + describe(t));
                    }
                });

        // ---------- 2.1) 定位权限回调（首次引导 / 拍照时按需申请） ----------
        locationPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(),
                result -> {
                    String id = pendingLocationId;
                    boolean asPermission = pendingLocationAsPermission;
                    pendingLocationId = null;
                    pendingLocationAsPermission = false;
                    if (id == null) return;
                    boolean fine = isGranted(result, Manifest.permission.ACCESS_FINE_LOCATION);
                    boolean coarse = isGranted(result, Manifest.permission.ACCESS_COARSE_LOCATION);
                    boolean ok = fine || coarse || hasLocationPermission();
                    if (asPermission) {
                        try {
                            JSONObject p = new JSONObject();
                            p.put("ok", true);
                            p.put("granted", ok);
                            deliver(id, p);
                        } catch (Throwable ignored) {
                        }
                    } else if (ok) {
                        startLocationLookup(id);
                    } else {
                        deliverError(id, "LOCATION_DENIED",
                                "未授予位置权限，无法在照片水印中记录位置。可在系统设置中开启位置权限后重试");
                    }
                });

        // ---------- 3) 网页 WebChromeClient 媒体捕获权限回调 ----------
        webPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestMultiplePermissions(),
                result -> {
                    PermissionRequest req = pendingWebPermission;
                    pendingWebPermission = null;
                    if (req == null) return;
                    boolean allGranted = true;
                    for (Map.Entry<String, Boolean> e : result.entrySet()) {
                        if (!Boolean.TRUE.equals(e.getValue())) allGranted = false;
                    }
                    try {
                        if (allGranted) {
                            req.grant(req.getResources());
                        } else {
                            req.deny();
                        }
                    } catch (Throwable t) {
                        Log.e(TAG, "handle web permission request failed", t);
                    }
                });

        // ---------- 4) 应用内相机页面返回 ----------
        cameraLauncher = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    final String id = pendingCameraId;
                    if (id == null) return;
                    Intent data = result.getData();
                    if (result.getResultCode() == RESULT_OK && data != null) {
                        pendingCameraId = null;
                        final String path = data.getStringExtra(CameraActivity.EXTRA_PATH);
                        if (path == null || path.isEmpty()) {
                            deliverError(id, "CAMERA_ERROR", "未获取到照片文件");
                            return;
                        }
                        readPhotoAndDeliver(id, path);
                    } else {
                        String err = data != null ? data.getStringExtra(CameraActivity.EXTRA_ERROR) : null;
                        if (err != null && !err.isEmpty()) {
                            // 应用内相机失败（CameraX 与自带兜底都失败）：再尝试一次系统相机 TakePicture 兜底
                            if (!systemFallbackTried) {
                                Log.w(TAG, "CameraActivity failed, try system TakePicture fallback: " + err);
                                fallbackSystemTakePicture(id);
                            } else {
                                pendingCameraId = null;
                                deliverError(id, "CAMERA_ERROR", err);
                            }
                        } else {
                            pendingCameraId = null;
                            deliverError(id, "USER_CANCELLED", "已取消拍照");
                        }
                    }
                });

        // ---------- 5) 系统相机兜底（TakePicture，FileProvider content:// URI） ----------
        takePictureLauncher = registerForActivityResult(
                new GrantFlagsTakePicture(),
                success -> {
                    final String id = pendingCameraId;
                    pendingCameraId = null;
                    if (id == null) return;
                    File f = takePictureFile;
                    takePictureFile = null;
                    // 部分国产 ROM 取消时也可能已写入文件；以文件是否有内容为准，兼容 success=false 但已拍照的情况
                    boolean ok = f != null && f.exists() && f.length() > 0;
                    if (ok) {
                        readPhotoAndDeliver(id, f.getAbsolutePath());
                    } else {
                        deliverError(id, "USER_CANCELLED", "已取消拍照");
                    }
                });

        // ---------- 6) 相册/文件选择器返回 ----------
        galleryLauncher = registerForActivityResult(
                new ActivityResultContracts.StartActivityForResult(),
                result -> {
                    final String id = pendingGalleryId;
                    pendingGalleryId = null;
                    if (id == null) return;
                    Intent data = result.getData();
                    if (result.getResultCode() == RESULT_OK && data != null && data.getData() != null) {
                        final Uri uri = data.getData();
                        new Thread(() -> {
                            try {
                                String dataUrl = ImageUtils.uriToDataUrl(getApplicationContext(), uri);
                                JSONObject p = new JSONObject();
                                p.put("ok", true);
                                p.put("dataUrl", dataUrl);
                                deliver(id, p);
                            } catch (Throwable t) {
                                deliverError(id, "GALLERY_ERROR", "读取图片失败：" + describe(t));
                            }
                        }).start();
                    } else {
                        deliverError(id, "USER_CANCELLED", "已取消选择");
                    }
                });

        injectNativeBridge();
        installWebChromeClient();
        installBackHandler();
        applyImmersiveFullscreen();
        installSystemInsetsListener();
        // 由外部应用（微信 / QQ / 文件管理）用本应用打开文件时，解析并转存到缓存供网页导入
        if (savedInstanceState == null) handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null) {
            setIntent(intent);
            handleIncomingIntent(intent);
        }
    }

    // ==================== 沉浸式全屏（隐藏顶部状态栏/系统信息栏） ====================

    /** 隐藏系统状态栏与导航栏，内容延伸到屏幕边缘；从边缘滑动可临时呼出系统栏 */
    private void applyImmersiveFullscreen() {
        try {
            Window window = getWindow();
            // 内容延伸到刘海/挖孔区域（安全区由 insets 回调转成 CSS 变量，页面导航栏自行留白）
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            WindowCompat.setDecorFitsSystemWindows(window, false);
            hideSystemBars();
        } catch (Throwable t) {
            Log.e(TAG, "applyImmersiveFullscreen failed", t);
        }
    }

    private void hideSystemBars() {
        try {
            Window window = getWindow();
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller == null) return;
            controller.setSystemBarsBehavior(
                    WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            controller.hide(WindowInsetsCompat.Type.systemBars());
        } catch (Throwable t) {
            Log.w(TAG, "hideSystemBars failed", t);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        hideSystemBars();
        try {
            ViewCompat.requestApplyInsets(getWindow().getDecorView());
        } catch (Throwable ignored) {
        }
    }

    /**
     * 监听系统 insets：
     *  - 把刘海/挖孔安全区换算成 CSS 像素推给网页（--safe-top/bottom/left/right）；
     *  - 输入法弹出时给 WebView 底部加 padding，等效 adjustResize（decorFits=false 时系统不再自动缩放）。
     */
    private void installSystemInsetsListener() {
        try {
            final View decor = getWindow().getDecorView();
            ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
                try {
                    Insets cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
                    Insets status = insets.getInsets(WindowInsetsCompat.Type.statusBars());
                    Insets nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
                    Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                    Insets gesture = insets.getInsets(WindowInsetsCompat.Type.mandatorySystemGestures());
                    int safeTop = Math.max(cutout.top, status.top);
                    int safeBottom = Math.max(Math.max(cutout.bottom, nav.bottom), gesture.bottom);
                    int safeLeft = Math.max(cutout.left, nav.left);
                    int safeRight = Math.max(cutout.right, nav.right);
                    updateSafeArea(safeTop, safeBottom, safeLeft, safeRight);

                    lastImeBottomPx = ime.bottom;
                    applyWebViewBottomInset();
                } catch (Throwable t) {
                    Log.w(TAG, "insets handling failed", t);
                }
                return insets;
            });
            ViewCompat.requestApplyInsets(decor);
        } catch (Throwable t) {
            Log.w(TAG, "installSystemInsetsListener failed", t);
        }
    }

    private void updateSafeArea(int topPx, int bottomPx, int leftPx, int rightPx) {
        try {
            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;
            String json = String.format(Locale.US,
                    "{\"top\":%.1f,\"bottom\":%.1f,\"left\":%.1f,\"right\":%.1f}",
                    topPx / density, bottomPx / density, leftPx / density, rightPx / density);
            if (json.equals(safeAreaJson)) return;
            safeAreaJson = json;
            pushSafeArea(json);
        } catch (Throwable ignored) {
        }
    }

    private void pushSafeArea(final String json) {
        final WebView wv = webView;
        if (wv == null) return;
        Runnable task = () -> {
            try {
                wv.evaluateJavascript(
                        "window.__gcApplySafeArea && window.__gcApplySafeArea(" + json + ");", null);
            } catch (Throwable ignored) {
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) task.run();
        else mainHandler.post(task);
    }

    /** 输入法弹出时缩小 WebView 可视高度（padding 区域被输入法覆盖，不影响观感） */
    private void applyWebViewBottomInset() {
        final WebView wv = webView;
        if (wv == null) return;
        final int pad = Math.max(0, lastImeBottomPx);
        if (pad == lastWebPadBottom) return;
        lastWebPadBottom = pad;
        Runnable task = () -> {
            try {
                wv.setPadding(wv.getPaddingLeft(), wv.getPaddingTop(), wv.getPaddingRight(), pad);
            } catch (Throwable ignored) {
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) task.run();
        else mainHandler.post(task);
    }

    @Override
    public void onDestroy() {
        try {
            stopLocationLookup();
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }

    private boolean renderGoneHandled = false;

    /**
     * 防闪退保护：WebView 渲染进程因内存不足被系统回收（多见于查看超大图纸）时，
     * 系统默认会让整个应用直接退出；这里改为提示并重建页面，本地数据不受影响。
     */
    private void installRenderProcessGuard() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || webView == null || getBridge() == null) return;
        try {
            // 继承 Capacitor 的 BridgeWebViewClient，仅额外重写 onRenderProcessGone 实现防闪退；
            // 必须保留 BridgeWebViewClient 的本地 https://localhost 资源加载 / JS 桥注入逻辑，
            // 否则页面无法加载（2.0 用空壳 WebViewClient 覆盖导致「网页无法加载」的根因）。
            webView.setWebViewClient(new BridgeWebViewClient(getBridge()) {
                @Override
                public boolean onRenderProcessGone(final WebView view, final android.webkit.RenderProcessGoneDetail detail) {
                    Log.w(TAG, "WebView render process gone, restarting");
                    try { Toast.makeText(MainActivity.this, "图纸过大导致显示中断，已自动恢复，建议精简图纸或用外部应用打开", Toast.LENGTH_LONG).show(); } catch (Throwable t) { }
                    try {
                        if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view);
                        view.destroy();
                    } catch (Throwable t) {
                        Log.w(TAG, "destroy crashed WebView failed", t);
                    }
                    webView = null;
                    if (renderGoneHandled) return true;
                    renderGoneHandled = true;
                    new Handler(Looper.getMainLooper()).postDelayed(() -> {
                        renderGoneHandled = false;
                        try { recreate(); } catch (Throwable t) { Log.e(TAG, "recreate failed", t); }
                    }, 400);
                    return true;
                }
            });
        } catch (Throwable t) {
            Log.w(TAG, "installRenderProcessGuard failed", t);
        }
    }

    /**
     * BridgeActivity.onCreate 内部会调用 load() 创建 Bridge 并开始加载页面。
     * 在 load() 里尽早注入 GcNative，确保页面首个脚本执行时 window.GcNative 已存在。
     */
    @Override
    protected void load() {
        super.load();
        injectNativeBridge();
    }

    private void injectNativeBridge() {        try {
            if (webView == null && getBridge() != null) webView = getBridge().getWebView();
            if (webView == null) return;
            webView.getSettings().setJavaScriptEnabled(true);
            webView.getSettings().setDomStorageEnabled(true);
            webView.addJavascriptInterface(new NativeBridge(), "GcNative");
        } catch (Throwable t) {
            Log.e(TAG, "addJavascriptInterface failed", t);
        }
    }

    // ==================== 返回键：应用内逐级返回，最外层双击退出 ====================

    private void installBackHandler() {
        try {
            getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    dispatchBackToWeb();
                }
            });
        } catch (Throwable t) {
            Log.e(TAG, "installBackHandler failed", t);
        }
    }

    /**
     * 返回键先交给网页 JS（window.__gcHandleBack）：
     *  - 返回 "handled"：应用内已处理（关闭弹窗 / 逐级返回 / 显示“再按一次退出程序”）；
     *  - 返回 "exit"：处于最外层首页且 2 秒内连续按了两次，才真正退出应用。
     */
    private void dispatchBackToWeb() {
        final WebView wv = webView;
        if (wv == null) {
            exitApp();
            return;
        }
        try {
            wv.evaluateJavascript(
                    "(function(){try{return (window.__gcHandleBack && window.__gcHandleBack()) || 'exit';}catch(e){return 'handled';}})()",
                    value -> {
                        if (value != null && value.contains("exit")) {
                            exitApp();
                        }
                    });
        } catch (Throwable t) {
            Log.e(TAG, "dispatchBackToWeb failed", t);
        }
    }

    private void exitApp() {
        try {
            finishAndRemoveTask();
        } catch (Throwable t) {
            finish();
        }
    }

    /**
     * 重写 WebChromeClient.onPermissionRequest：WebView 网页申请摄像头/麦克风时，
     * 先同步申请对应系统权限，授予后 request.grant(request.getResources()) 放行。
     * 仍继承 Capacitor 的 BridgeWebChromeClient，确保 <input type=file> 文件选择等功能不受影响。
     */
    private void installWebChromeClient() {
        if (webView == null || getBridge() == null) return;
        try {
            webView.setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    handleWebPermissionRequest(request);
                }
            });
        } catch (Throwable t) {
            Log.e(TAG, "installWebChromeClient failed", t);
        }
    }

    private void handleWebPermissionRequest(final PermissionRequest request) {
        if (request == null) return;
        String[] resources = request.getResources();
        boolean wantVideo = containsResource(resources, PermissionRequest.RESOURCE_VIDEO_CAPTURE);
        boolean wantAudio = containsResource(resources, PermissionRequest.RESOURCE_AUDIO_CAPTURE);
        if (!wantVideo && !wantAudio) {
            // 非媒体捕获请求（如受保护媒体等）直接拒绝
            try {
                request.deny();
            } catch (Throwable ignored) {
            }
            return;
        }

        final List<String> need = new ArrayList<>();
        if (wantVideo) need.add(Manifest.permission.CAMERA);
        if (wantAudio) need.add(Manifest.permission.RECORD_AUDIO);

        // 把尚未授予的权限过滤出来
        final List<String> missing = new ArrayList<>();
        for (String perm : need) {
            if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                missing.add(perm);
            }
        }
        if (missing.isEmpty()) {
            try {
                request.grant(resources);
            } catch (Throwable t) {
                Log.e(TAG, "grant web permission failed", t);
            }
            return;
        }
        if (pendingWebPermission != null) {
            try {
                request.deny();
            } catch (Throwable ignored) {
            }
            return;
        }
        pendingWebPermission = request;
        try {
            webPermissionLauncher.launch(missing.toArray(new String[0]));
        } catch (Throwable t) {
            pendingWebPermission = null;
            Log.e(TAG, "launch web permission request failed", t);
            try {
                request.deny();
            } catch (Throwable ignored) {
            }
        }
    }

    private static boolean containsResource(String[] resources, String target) {
        if (resources == null) return false;
        for (String r : resources) {
            if (target.equals(r)) return true;
        }
        return false;
    }

    // ==================== 相机启动 ====================

    private void launchCameraActivity() {
        final String id = pendingCameraId;
        if (id == null) return;
        try {
            Intent intent = new Intent(this, CameraActivity.class);
            cameraLauncher.launch(intent);
        } catch (ActivityNotFoundException e) {
            Log.e(TAG, "CameraActivity not found, fallback to system camera", e);
            fallbackSystemTakePicture(id);
        } catch (Throwable t) {
            Log.e(TAG, "launch CameraActivity failed", t);
            fallbackSystemTakePicture(id);
        }
    }

    /**
     * 系统相机兜底：用 FileProvider 生成 content:// URI（Android 7.0+ 禁止 file://），
     * 输出到 getExternalFilesDir(DIRECTORY_PICTURES)/GcCamera/（对应 file_paths 的 external-files-path）。
     */
    private void fallbackSystemTakePicture(String id) {
        if (systemFallbackTried) {
            pendingCameraId = null;
            deliverError(id, "CAMERA_ERROR", "相机不可用，请检查设备是否具备可用的相机应用");
            return;
        }
        // 若已经走到系统相机且正在等待结果，避免重复启动覆盖
        if (takePictureFile != null) return;
        systemFallbackTried = true;
        try {
            File dir = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
            if (dir == null) dir = getCacheDir();
            File sub = new File(dir, "GcCamera");
            if (!sub.exists() && !sub.mkdirs()) {
                sub = dir;
            }
            File out = new File(sub, "IMG_" + System.currentTimeMillis() + ".jpg");
            takePictureFile = out;
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", out);
            takePictureLauncher.launch(uri);
        } catch (ActivityNotFoundException e) {
            Log.e(TAG, "No system camera app", e);
            takePictureFile = null;
            pendingCameraId = null;
            deliverError(id, "CAMERA_ERROR", "未找到可用的系统相机应用，无法拍照");
        } catch (Throwable t) {
            Log.e(TAG, "fallback system camera failed", t);
            takePictureFile = null;
            pendingCameraId = null;
            deliverError(id, "CAMERA_ERROR", "无法启动系统相机：" + describe(t));
        }
    }

    private void readPhotoAndDeliver(final String id, final String path) {
        new Thread(() -> {
            try {
                File f = new File(path);
                String dataUrl = ImageUtils.fileToDataUrl(f);
                // 仅清理本次应用内相机缓存文件；外部私有目录文件保留（避免用户刚拍的照片被立即删除）
                if (path.contains("/cache/camera/")) {
                    try {
                        f.delete();
                    } catch (Throwable ignored) {
                    }
                }
                JSONObject p = new JSONObject();
                p.put("ok", true);
                p.put("dataUrl", dataUrl);
                deliver(id, p);
            } catch (Throwable t) {
                deliverError(id, "CAMERA_ERROR", "处理照片失败：" + describe(t));
            }
        }).start();
    }

    // ==================== 权限判断与弹窗 ====================

    private boolean hasCameraPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean shouldShowCameraRationale() {
        return shouldShowRequestPermissionRationale(Manifest.permission.CAMERA);
    }

    private boolean hasAskedCamera() {
        return getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_CAMERA_ASKED, false);
    }

    private void setCameraAsked(boolean asked) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_CAMERA_ASKED, asked).apply();
    }

    /** 用户勾选“不再询问”/永久拒绝后：提示并引导去系统设置 */
    private void showNeedCameraPermissionDialog() {
        runOnUiThread(() -> {
            try {
                if (isFinishing() || isDestroyed()) return;
                new AlertDialog.Builder(this)
                        .setTitle("需要相机权限")
                        .setMessage("需要相机权限才能拍照")
                        .setPositiveButton("去设置", (dialog, which) -> openSystemAppSettings())
                        .setNegativeButton("取消", (dialog, which) -> dialog.dismiss())
                        .show();
            } catch (Throwable t) {
                Log.e(TAG, "showNeedCameraPermissionDialog failed", t);
            }
        });
    }

    private void openSystemAppSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            // 按规范使用 Uri.fromParts 构造 package:xxx
            intent.setData(Uri.fromParts("package", getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Throwable t) {
            Log.e(TAG, "openAppSettings failed", t);
        }
    }

    // ==================== 位置信息（水印定位） ====================

    private boolean hasLocationPermission() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED) return true;
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void stopLocationLookup() {
        try {
            if (activeLocationManager != null && activeLocationListener != null) {
                activeLocationManager.removeUpdates(activeLocationListener);
            }
        } catch (Throwable ignored) {
        }
        if (activeLocationTimeout != null) {
            try { mainHandler.removeCallbacks(activeLocationTimeout); } catch (Throwable ignored) {
            }
        }
        activeLocationId = null;
        activeLocationManager = null;
        activeLocationListener = null;
        activeLocationTimeout = null;
        locationFallback = null;
    }

    private void startLocationLookup(final String id) {
        if (activeLocationId != null) {
            deliverError(id, "BUSY", "正在定位，请稍候");
            return;
        }
        try {
            final LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            if (lm == null) {
                deliverError(id, "LOCATION_ERROR", "系统定位服务不可用");
                return;
            }
            Location last = null;
            try {
                for (String provider : lm.getProviders(true)) {
                    Location l = lm.getLastKnownLocation(provider);
                    if (l == null) continue;
                    if (last == null || l.getTime() > last.getTime()) last = l;
                }
            } catch (Throwable t) {
                Log.w(TAG, "getLastKnownLocation failed", t);
            }
            // 2 分钟内的最近位置直接使用，避免拍照等待
            if (last != null && System.currentTimeMillis() - last.getTime() <= 120000L) {
                deliverLocationResult(id, last);
                return;
            }
            locationFallback = last;
            activeLocationId = id;
            activeLocationManager = lm;
            final LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location location) {
                    String rid = activeLocationId;
                    if (rid == null || location == null) return;
                    stopLocationLookup();
                    deliverLocationResult(rid, location);
                }

                @Override
                public void onStatusChanged(String provider, int status, Bundle extras) {
                }

                @Override
                public void onProviderEnabled(String provider) {
                }

                @Override
                public void onProviderDisabled(String provider) {
                }
            };
            activeLocationListener = listener;
            boolean requested = false;
            for (String provider : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
                try {
                    if (lm.isProviderEnabled(provider)) {
                        lm.requestLocationUpdates(provider, 0L, 0f, listener, Looper.getMainLooper());
                        requested = true;
                    }
                } catch (Throwable t) {
                    Log.w(TAG, "requestLocationUpdates failed: " + provider, t);
                }
            }
            if (!requested) {
                Location fb = locationFallback;
                stopLocationLookup();
                if (fb != null) deliverLocationResult(id, fb);
                else deliverError(id, "LOCATION_UNAVAILABLE", "定位服务未开启，请在系统设置中开启位置信息后重试");
                return;
            }
            activeLocationTimeout = () -> {
                String rid = activeLocationId;
                Location fb = locationFallback;
                stopLocationLookup();
                if (rid == null) return;
                if (fb != null) deliverLocationResult(rid, fb);
                else deliverError(rid, "LOCATION_TIMEOUT", "获取位置超时，请到开阔处或开启 GPS 后重试");
            };
            mainHandler.postDelayed(activeLocationTimeout, 8000);
        } catch (Throwable t) {
            Log.e(TAG, "startLocationLookup failed", t);
            stopLocationLookup();
            deliverError(id, "LOCATION_ERROR", "获取位置失败：" + describe(t));
        }
    }

    /** 定位成功后：后台线程做逆地理编码（地址），再回传 JS */
    private void deliverLocationResult(final String id, final Location loc) {
        final double lat = loc.getLatitude();
        final double lng = loc.getLongitude();
        final float acc = loc.getAccuracy();
        new Thread(() -> {
            String address = "";
            try {
                if (Geocoder.isPresent()) {
                    Geocoder geocoder = new Geocoder(MainActivity.this, Locale.getDefault());
                    List<Address> list = geocoder.getFromLocation(lat, lng, 1);
                    if (list != null && !list.isEmpty()) {
                        Address a = list.get(0);
                        String line = a.getAddressLine(0);
                        if (line != null && !line.trim().isEmpty()) {
                            address = line.trim();
                        } else {
                            StringBuilder sb = new StringBuilder();
                            if (a.getCountryName() != null) sb.append(a.getCountryName());
                            if (a.getAdminArea() != null) sb.append(a.getAdminArea());
                            if (a.getLocality() != null) sb.append(a.getLocality());
                            if (a.getSubLocality() != null) sb.append(a.getSubLocality());
                            if (a.getThoroughfare() != null) sb.append(a.getThoroughfare());
                            if (a.getSubThoroughfare() != null) sb.append(a.getSubThoroughfare());
                            address = sb.toString();
                        }
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "reverse geocode failed", t);
            }
            try {
                JSONObject p = new JSONObject();
                p.put("ok", true);
                p.put("latitude", lat);
                p.put("longitude", lng);
                p.put("accuracy", acc);
                p.put("address", address == null ? "" : address);
                deliver(id, p);
            } catch (Throwable t) {
                deliverError(id, "LOCATION_ERROR", "返回位置数据失败：" + describe(t));
            }
        }).start();
    }

    private void deliver(String id, JSONObject payload) {
        if (id == null) return;
        final String js = "window.__gcNativeResult && window.__gcNativeResult("
                + JSONObject.quote(id) + "," + payload.toString() + ");";
        Runnable task = () -> {
            if (webView == null) return;
            try {
                webView.evaluateJavascript(js, null);
            } catch (Throwable t) {
                Log.e(TAG, "evaluateJavascript failed", t);
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) task.run();
        else mainHandler.post(task);
    }

    private void deliverError(String id, String code, String message) {
        try {
            JSONObject p = new JSONObject();
            p.put("ok", false);
            p.put("code", code);
            p.put("message", message);
            deliver(id, p);
        } catch (Throwable ignored) {
        }
    }

    private static String describe(Throwable t) {
        if (t == null) return "未知错误";
        String msg = t.getMessage();
        return t.getClass().getSimpleName() + (msg == null || msg.isEmpty() ? "" : "：" + msg);
    }

    // ==================== 外部文件打开（微信 / QQ「用其他应用打开」） ====================

    /**
     * 处理 ACTION_VIEW / ACTION_SEND 传入的文件 URI：
     * 后台线程把内容复制到 cache/incoming/ 下，记录待处理信息并通知网页（JS 也可主动 peek）。
     */
    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(action)) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(action)) {
            try {
                if (intent.getExtras() != null) {
                    Object stream = intent.getExtras().get(Intent.EXTRA_STREAM);
                    if (stream instanceof Uri) {
                        uri = (Uri) stream;
                    } else if (stream instanceof String) {
                        uri = Uri.parse((String) stream);
                    } else if (stream instanceof ArrayList) {
                        for (Object o : (ArrayList<?>) stream) {
                            if (o instanceof Uri) { uri = (Uri) o; break; }
                        }
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "read EXTRA_STREAM failed", t);
            }
            if (uri == null) uri = intent.getData();
        } else {
            return;
        }
        if (uri == null) {
            try {
                ClipData clip = intent.getClipData();
                if (clip != null && clip.getItemCount() > 0) uri = clip.getItemAt(0).getUri();
            } catch (Throwable ignored) {
            }
        }
        if (uri == null) return;
        String mime = intent.getType();
        if (mime == null || mime.trim().isEmpty()) {
            try { mime = getContentResolver().getType(uri); } catch (Throwable ignored) { }
        }
        final Uri target = uri;
        final String mimeType = mime;
        Thread th = new Thread(() -> copyIncomingFile(target, mimeType), "gc-incoming-copy");
        th.start();
    }

    private String resolveIncomingName(Uri uri, String mime) {
        String name = null;
        if ("content".equalsIgnoreCase(uri.getScheme())) {
            Cursor c = null;
            try {
                c = getContentResolver().query(uri, new String[]{android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null);
                if (c != null && c.moveToFirst()) {
                    int idx = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0) {
                        String v = c.getString(idx);
                        if (v != null && !v.trim().isEmpty()) name = v;
                    }
                }
            } catch (Throwable t) {
                Log.w(TAG, "query display name failed", t);
            } finally {
                if (c != null) {
                    try { c.close(); } catch (Throwable ignored) { }
                }
            }
        }
        if (name == null || name.trim().isEmpty()) {
            String seg = uri.getLastPathSegment();
            if (seg != null) {
                int slash = seg.lastIndexOf('/');
                if (slash >= 0) seg = seg.substring(slash + 1);
                name = seg;
            }
        }
        name = sanitizeIncomingName(name);
        // 无扩展名时按 MIME 补全，便于网页端识别文件类型（如 PDF / Excel / DWG）
        if (name.indexOf('.') < 0 && mime != null && !mime.trim().isEmpty()) {
            try {
                String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime.trim());
                if (ext != null && !ext.isEmpty()) name = name + "." + ext;
            } catch (Throwable ignored) {
            }
        }
        return name;
    }

    private static String sanitizeIncomingName(String raw) {
        String s = raw == null ? "" : raw.trim();
        s = s.replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]", "_");
        while (s.startsWith(".")) s = s.substring(1);
        if (s.isEmpty()) s = "导入文件";
        if (s.length() > 100) {
            int dot = s.lastIndexOf('.');
            String ext = (dot > 0 && s.length() - dot <= 8) ? s.substring(dot) : "";
            String base = ext.isEmpty() ? s : s.substring(0, dot);
            if (base.length() > 100 - ext.length()) base = base.substring(0, 100 - ext.length());
            s = base + ext;
        }
        return s;
    }

    private void cleanupOldIncoming(File dir) {
        try {
            File[] files = dir.listFiles();
            if (files == null) return;
            long now = System.currentTimeMillis();
            for (File f : files) {
                if (f.isFile() && now - f.lastModified() > 24L * 3600L * 1000L) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private void copyIncomingFile(Uri uri, String mime) {
        try {
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if (!"content".equals(scheme) && !"file".equals(scheme)) {
                throw new IllegalArgumentException("不支持的文件地址");
            }
            String displayName = resolveIncomingName(uri, mime);
            File dir = new File(getCacheDir(), "incoming");
            if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("无法创建缓存目录");
            cleanupOldIncoming(dir);
            File out = new File(dir, System.currentTimeMillis() + "_" + sanitizeIncomingName(displayName));
            InputStream in = null;
            if ("content".equals(scheme)) {
                in = getContentResolver().openInputStream(uri);
            } else if (uri.getPath() != null) {
                in = new FileInputStream(new File(uri.getPath()));
            }
            if (in == null) throw new IllegalStateException("无法打开文件");
            long total = 0;
            try (InputStream is = in; FileOutputStream fos = new FileOutputStream(out)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = is.read(buf)) != -1) {
                    total += n;
                    if (total > MAX_INCOMING_BYTES) {
                        throw new IllegalStateException("文件超过 300MB 限制");
                    }
                    fos.write(buf, 0, n);
                }
                fos.flush();
            }
            if (total <= 0) {
                //noinspection ResultOfMethodCallIgnored
                out.delete();
                throw new IllegalStateException("文件内容为空");
            }
            JSONObject info = new JSONObject();
            info.put("name", displayName);
            info.put("mime", mime == null ? "" : mime);
            info.put("size", total);
            info.put("path", "incoming/" + out.getName());
            pendingIncomingJson = info.toString();
            notifyIncomingReady();
        } catch (Throwable t) {
            Log.e(TAG, "copyIncomingFile failed", t);
            final String msg = (t.getMessage() == null || t.getMessage().isEmpty()) ? describe(t) : t.getMessage();
            runOnUiThread(() -> {
                try {
                    Toast.makeText(MainActivity.this, "读取分享的文件失败：" + msg, Toast.LENGTH_LONG).show();
                } catch (Throwable ignored) {
                }
            });
        }
    }

    private void notifyIncomingReady() {
        final WebView wv = webView;
        if (wv == null) return;
        Runnable task = () -> {
            try {
                wv.evaluateJavascript("window.__gcOnIncomingFile && window.__gcOnIncomingFile();", null);
            } catch (Throwable ignored) {
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) task.run();
        else mainHandler.post(task);
    }

    // ==================== 用系统 CAD 应用打开图纸 ====================

    private static void addMimeCandidate(List<String> list, String mime) {
        if (mime == null || mime.isEmpty()) return;
        if (!list.contains(mime)) list.add(mime);
    }

    private String getRememberedViewerPkg() {
        return getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_DRAWING_VIEWER_PKG, "");
    }

    private void setRememberedViewerPkg(String pkg) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString(KEY_DRAWING_VIEWER_PKG, pkg == null ? "" : pkg).apply();
    }

    // 构造打开图纸用的 MIME 候选列表。
    // 真机验证（小米10Pro/广联达CAD）：广联达注册了 application/acad，且该 MIME 仅匹配 8 个 app
    // （无相册/压缩工具）；而 application/octet-stream 匹配 18 个（含压缩工具/网盘），image/vnd.dwg
    // 匹配 36 个（相册排第一）。故用 application/acad 打头精准锁定 CAD app。
    // 绝不用 image 家族（相册）和 octet-stream（压缩工具）打头。
    private List<String> buildMimeCandidates(String mimeType) {
        List<String> candidates = new ArrayList<>();
        addMimeCandidate(candidates, "application/acad");
        addMimeCandidate(candidates, "application/x-acad");
        addMimeCandidate(candidates, "application/autocad_dwg");
        addMimeCandidate(candidates, "application/dwg");
        addMimeCandidate(candidates, "application/x-dwg");
        if (mimeType != null && mimeType.contains("dxf")) {
            addMimeCandidate(candidates, "application/dxf");
        }
        return candidates;
    }

    // CAD 看图 app 包名关键词（用于从 queryIntentActivities 结果里过滤出真正的 CAD app）
    private static final String[] CAD_PKG_HINTS = {
            "cad", "dwg", "dxf", "drawing", "autocad", "gstar", "glodon", "浩辰", "看图", "图纸"
    };
    // 明确排除的无关 app（相册/压缩/网盘/浏览器/音乐等）
    private static final String[] NON_CAD_PKG_HINTS = {
            "gallery", "photo", "camera", "zarchiver", "rar", "zip", "netdisk", "baidu",
            "ucmobile", "quark", "mtt", "cloudmusic", "browser", "filemanager", "miui"
    };

    private boolean isCadCandidate(String pkg) {
        if (pkg == null) return false;
        String p = pkg.toLowerCase();
        for (String h : NON_CAD_PKG_HINTS) if (p.contains(h)) return false;
        for (String h : CAD_PKG_HINTS) if (p.contains(h)) return true;
        return false;
    }

    private Intent buildViewIntent(Uri uri, String mime, String fileName) {
        Intent view = new Intent(Intent.ACTION_VIEW);
        view.setDataAndType(uri, mime);
        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        view.setClipData(ClipData.newUri(getContentResolver(), fileName, uri));
        return view;
    }

    private void deliverOpenOk(String id) {
        try {
            JSONObject p = new JSONObject();
            p.put("ok", true);
            p.put("opened", true);
            deliver(id, p);
        } catch (Throwable ignored) {
        }
    }

    // 用指定 package 的 app 直接打开图纸（记住的默认应用用）；失败返回 false
    private boolean openDrawingWithPkg(Uri uri, List<String> candidates, String fileName, String pkg) {
        for (String mime : candidates) {
            try {
                Intent view = buildViewIntent(uri, mime, fileName);
                view.setPackage(pkg);
                startActivity(view);
                return true;
            } catch (ActivityNotFoundException e) {
                Log.w(TAG, "openDrawingWithPkg: " + pkg + " no handler for " + mime);
            } catch (Throwable t) {
                Log.w(TAG, "openDrawingWithPkg failed", t);
            }
        }
        return false;
    }

    // 用系统已安装的 CAD 看图应用打开图纸。
    // 首次：queryIntentActivities 查出 CAD app 列表，用户选一次并记住包名。
    // 后续：用记住的包名 setPackage 直接打开，不再弹面板。
    // 真机验证：application/acad 精准匹配 CAD app（广联达），Manifest queries 已声明该 MIME，
    // queryIntentActivities 在 APP 进程内可查到广联达。
    private void startOpenDrawing(final String id, final String filePath, final String mimeType, final String title) {
        try {
            File f = resolveShareFile(filePath);
            if (f == null || !f.exists() || !f.isFile()) {
                deliverError(id, "FILE_NOT_FOUND", "图纸文件不存在或已失效，请重新导入后再试");
                return;
            }
            final Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", f);
            final List<String> candidates = buildMimeCandidates(mimeType);
            final String fileName = f.getName();

            // 1. 用记住的默认 CAD app 直接打开
            String remembered = getRememberedViewerPkg();
            if (!remembered.isEmpty()) {
                if (openDrawingWithPkg(uri, candidates, fileName, remembered)) {
                    deliverOpenOk(id);
                    return;
                }
                // 记住的 app 卸载或无法处理：清除记忆，重新选择
                setRememberedViewerPkg("");
                Log.w(TAG, "remembered CAD viewer " + remembered + " unavailable, re-choosing");
            }

            // 2. 查询能处理图纸的 CAD app（用 application/acad 精准匹配）
            final List<ResolveInfo> cadApps = queryCadApps(uri, candidates, fileName);
            if (cadApps.size() == 1) {
                // 只有一个 CAD app：直接打开并记住
                String pkg = cadApps.get(0).activityInfo.packageName;
                if (openDrawingWithPkg(uri, candidates, fileName, pkg)) {
                    setRememberedViewerPkg(pkg);
                    deliverOpenOk(id);
                } else {
                    deliverError(id, "OPEN_ERROR", "所选应用无法打开图纸，请重试");
                }
                return;
            }
            if (cadApps.size() > 1) {
                // 多个 CAD app：弹列表让用户选，记住选择
                showCadAppChooser(id, uri, candidates, fileName, cadApps);
                return;
            }

            // 3. 没查到 CAD app：fallback 用 application/acad 隐式 intent（让系统弹面板）
            for (String mime : candidates) {
                try {
                    Intent view = buildViewIntent(uri, mime, fileName);
                    startActivity(view);
                    deliverOpenOk(id);
                    return;
                } catch (ActivityNotFoundException e) {
                    Log.w(TAG, "openDrawing fallback: no app for " + mime);
                } catch (SecurityException e) {
                    Log.w(TAG, "openDrawing fallback: permission for " + mime, e);
                }
            }
            deliverError(id, "NO_CAD_APP",
                    "未找到可打开图纸的应用，请先安装 CAD 看图软件（如广联达 CAD、CAD 看图王、浩辰 CAD 等），或使用「分享」发送到其他设备查看");
        } catch (Throwable t) {
            Log.e(TAG, "startOpenDrawing failed", t);
            deliverError(id, "OPEN_ERROR", "打开图纸失败：" + describe(t));
        }
    }

    // 查询能处理图纸的 CAD app（去重、排除自身、过滤无关 app）
    private List<ResolveInfo> queryCadApps(Uri uri, List<String> candidates, String fileName) {
        List<ResolveInfo> apps = new ArrayList<>();
        String selfPkg = getPackageName();
        for (String mime : candidates) {
            try {
                Intent probe = buildViewIntent(uri, mime, fileName);
                List<ResolveInfo> found = getPackageManager().queryIntentActivities(probe, 0);
                for (ResolveInfo ri : found) {
                    if (ri == null || ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.equals(selfPkg) || !isCadCandidate(pkg)) continue;
                    boolean dup = false;
                    for (ResolveInfo e : apps) {
                        if (e.activityInfo.packageName.equals(pkg)) { dup = true; break; }
                    }
                    if (!dup) apps.add(ri);
                }
            } catch (Throwable t) {
                Log.w(TAG, "queryCadApps for " + mime + " failed", t);
            }
        }
        Log.i(TAG, "queryCadApps: found " + apps.size() + " CAD app(s): " + apps.toString());
        return apps;
    }

    // 弹 CAD app 选择列表，用户选后记住包名
    private void showCadAppChooser(final String id, final Uri uri, final List<String> candidates,
                                   final String fileName, final List<ResolveInfo> apps) {
        try {
            if (isFinishing() || isDestroyed()) {
                deliverError(id, "OPEN_ERROR", "页面状态异常，请重试");
                return;
            }
            final String[] labels = new String[apps.size()];
            for (int i = 0; i < apps.size(); i++) {
                try {
                    labels[i] = apps.get(i).loadLabel(getPackageManager()).toString();
                } catch (Throwable t) {
                    labels[i] = apps.get(i).activityInfo.packageName;
                }
            }
            new AlertDialog.Builder(this)
                    .setTitle("选择 CAD 看图应用")
                    .setMessage("选择后将默认使用该应用打开图纸")
                    .setItems(labels, (DialogInterface dialog, int which) -> {
                        String pkg = apps.get(which).activityInfo.packageName;
                        if (openDrawingWithPkg(uri, candidates, fileName, pkg)) {
                            setRememberedViewerPkg(pkg);
                            deliverOpenOk(id);
                        } else {
                            deliverError(id, "OPEN_ERROR", "所选应用无法打开图纸，请重试");
                        }
                    })
                    .setOnCancelListener(d -> deliverError(id, "USER_CANCELLED", "已取消打开图纸"))
                    .show();
        } catch (Throwable t) {
            Log.e(TAG, "showCadAppChooser failed", t);
            deliverError(id, "OPEN_ERROR", "打开选择面板失败：" + describe(t));
        }
    }

    // ==================== 保存图片到系统相册（MediaStore） ====================

    private static String sanitizeFileName(String raw, String fallback) {
        String s = raw == null ? "" : raw.trim();
        s = s.replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]", "_").trim();
        while (s.startsWith(".")) s = s.substring(1);
        if (s.isEmpty()) s = fallback;
        if (s.length() > 80) s = s.substring(0, 80);
        return s;
    }

    /**
     * 把 dataURL 图片写入系统相册（MediaStore），相册/文件管理器可直接看到：
     *  - Android 10+：MediaStore RELATIVE_PATH = Pictures/清单相机，无需存储权限；
     *  - Android 9-：写入公共 Pictures/清单相机 并通知媒体扫描（需 WRITE_EXTERNAL_STORAGE）。
     */
    private void startSaveImageToGallery(final String id, final String dataUrl, final String fileName) {
        new Thread(() -> {
            try {
                if (dataUrl == null || !dataUrl.startsWith("data:image/")) {
                    throw new IllegalArgumentException("图片数据无效");
                }
                int comma = dataUrl.indexOf(',');
                if (comma < 0) throw new IllegalArgumentException("图片数据无效");
                String header = dataUrl.substring(5, comma); // image/jpeg;base64
                int semi = header.indexOf(';');
                String mime = semi > 0 ? header.substring(0, semi) : header;
                if (!mime.startsWith("image/")) mime = "image/jpeg";
                byte[] bytes = Base64.decode(dataUrl.substring(comma + 1), Base64.DEFAULT);
                if (bytes == null || bytes.length == 0) throw new IllegalStateException("图片内容为空");

                String ext = "image/png".equals(mime) ? ".png" : ("image/webp".equals(mime) ? ".webp" : ".jpg");
                String name = sanitizeFileName(fileName, "工程照片_" + System.currentTimeMillis());
                int dot = name.lastIndexOf('.');
                String base = dot > 0 ? name.substring(0, dot) : name;
                name = base + ext;

                String uriStr;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                    values.put(MediaStore.Images.Media.MIME_TYPE, mime);
                    values.put(MediaStore.Images.Media.RELATIVE_PATH,
                            Environment.DIRECTORY_PICTURES + "/清单相机");
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);
                    Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                    Uri uri = resolver.insert(collection, values);
                    if (uri == null) throw new IllegalStateException("系统相册创建文件失败");
                    boolean written = false;
                    try (OutputStream os = resolver.openOutputStream(uri)) {
                        if (os == null) throw new IllegalStateException("无法写入系统相册");
                        os.write(bytes);
                        os.flush();
                        written = true;
                    } finally {
                        if (!written) {
                            try { resolver.delete(uri, null, null); } catch (Throwable ignored) {}
                        }
                    }
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.Images.Media.IS_PENDING, 0);
                    resolver.update(uri, done, null, null);
                    uriStr = uri.toString();
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(
                            Environment.DIRECTORY_PICTURES), "清单相机");
                    if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("无法创建相册目录");
                    File out = new File(dir, name);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(bytes);
                        fos.flush();
                    }
                    MediaScannerConnection.scanFile(this,
                            new String[]{out.getAbsolutePath()}, new String[]{mime}, null);
                    uriStr = Uri.fromFile(out).toString();
                }

                JSONObject p = new JSONObject();
                p.put("ok", true);
                p.put("name", name);
                p.put("uri", uriStr);
                deliver(id, p);
            } catch (Throwable t) {
                Log.e(TAG, "saveImageToGallery failed", t);
                deliverError(id, "SAVE_ERROR", "保存到相册失败：" + describe(t));
            }
        }).start();
    }

    // ==================== 分享导出文件（ZIP / KC） ====================

    /** 只允许分享本应用缓存目录内的文件，防止任意路径读取 */
    private File resolveShareFile(String path) throws Exception {
        if (path == null || path.trim().isEmpty()) return null;
        String p = path.trim();
        if (p.startsWith("file://")) {
            Uri u = Uri.parse(p);
            p = u.getPath();
        }
        if (p == null || p.isEmpty()) return null;
        File f = new File(p);
        if (!f.isAbsolute()) f = new File(getCacheDir(), p);
        String abs = f.getCanonicalPath();
        String cacheDir = getCacheDir().getCanonicalPath();
        if (!abs.startsWith(cacheDir + File.separator)) return null;
        return f;
    }

    /**
     * 调起系统分享面板（QQ / 微信 / 文件管理等）发送导出的 ZIP 或 .KC 文件。
     * 文件经 FileProvider 转成 content:// URI 并授予临时读权限。
     */
    private void startShareFile(final String id, final String filePath, final String mimeType, final String title) {
        runOnUiThread(() -> {
            try {
                File f = resolveShareFile(filePath);
                if (f == null || !f.exists() || !f.isFile()) {
                    deliverError(id, "FILE_NOT_FOUND", "导出文件不存在或已失效，请重新导出");
                    return;
                }
                Uri uri = FileProvider.getUriForFile(MainActivity.this,
                        getPackageName() + ".fileprovider", f);
                String fileName = f.getName();
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mimeType == null || mimeType.trim().isEmpty()
                        ? "application/octet-stream" : mimeType.trim());
                send.putExtra(Intent.EXTRA_STREAM, uri);
                // EXTRA_TITLE / ClipData 标签都写入真实文件名（含 .kc / .zip 后缀），
                // 避免 QQ、微信等接收端拿不到文件名时按 MIME 猜测成 .bin
                send.putExtra(Intent.EXTRA_TITLE, fileName);
                if (title != null && !title.isEmpty()) {
                    send.putExtra(Intent.EXTRA_SUBJECT, title);
                } else {
                    send.putExtra(Intent.EXTRA_SUBJECT, fileName);
                }
                send.setClipData(ClipData.newUri(getContentResolver(), fileName, uri));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, title == null ? "分享文件" : title);
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(chooser);

                JSONObject p = new JSONObject();
                p.put("ok", true);
                p.put("shared", true);
                p.put("fileName", f.getName());
                deliver(id, p);
            } catch (Throwable t) {
                Log.e(TAG, "shareFile failed", t);
                deliverError(id, "SHARE_ERROR", "打开分享面板失败：" + describe(t));
            }
        });
    }

    private static boolean isGranted(Map<String, Boolean> map, String permission) {
        Boolean v = map == null ? null : map.get(permission);
        return Boolean.TRUE.equals(v);
    }

    // ==================== JS 桥 ====================

    /** 暴露给网页 JS 的原生桥：window.GcNative */
    public class NativeBridge {

        @JavascriptInterface
        public String checkCameraPermission() {
            return hasCameraPermission() ? "granted" : "denied";
        }

        /**
         * 单独申请相机权限（用于拍照前检查）。
         * 若用户已永久拒绝（shouldShowRequestPermissionRationale=false 且询问过），直接弹“去设置”对话框。
         */
        @JavascriptInterface
        public void requestCameraPermission(final String id) {
            runOnUiThread(() -> {
                try {
                    if (hasCameraPermission()) {
                        JSONObject p = new JSONObject();
                        p.put("ok", true);
                        p.put("granted", true);
                        deliver(id, p);
                        return;
                    }
                    if (pendingPermissionId != null) {
                        deliverError(id, "BUSY", "正在申请权限，请稍候");
                        return;
                    }
                    if (hasAskedCamera() && !shouldShowCameraRationale()) {
                        // 已勾选“不再询问”：弹提示 -> 去设置
                        JSONObject p = new JSONObject();
                        p.put("ok", true);
                        p.put("granted", false);
                        deliver(id, p);
                        showNeedCameraPermissionDialog();
                        return;
                    }
                    pendingPermissionId = id;
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
                } catch (Throwable t) {
                    pendingPermissionId = null;
                    deliverError(id, "PERMISSION_ERROR", "申请相机权限失败：" + describe(t));
                }
            });
        }

        /**
         * 首次启动/媒体+定位授权：按系统版本申请相机 + 媒体 + 位置权限
         *  - Android 13+：CAMERA + READ_MEDIA_IMAGES + READ_MEDIA_VIDEO + ACCESS_FINE/COARSE_LOCATION
         *  - Android 6~12：CAMERA + READ_EXTERNAL_STORAGE + ACCESS_FINE/COARSE_LOCATION
         */
        @JavascriptInterface
        public void requestMediaPermissions(final String id) {
            runOnUiThread(() -> {
                try {
                    if (pendingMediaId != null) {
                        deliverError(id, "BUSY", "正在申请权限，请稍候");
                        return;
                    }
                    List<String> perms = new ArrayList<>();
                    perms.add(Manifest.permission.CAMERA);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        perms.add(Manifest.permission.READ_MEDIA_IMAGES);
                        perms.add(Manifest.permission.READ_MEDIA_VIDEO);
                    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        perms.add(Manifest.permission.READ_EXTERNAL_STORAGE);
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        perms.add(Manifest.permission.ACCESS_FINE_LOCATION);
                        perms.add(Manifest.permission.ACCESS_COARSE_LOCATION);
                    }
                    boolean allGranted = true;
                    for (String perm : perms) {
                        if (ContextCompat.checkSelfPermission(MainActivity.this, perm)
                                != PackageManager.PERMISSION_GRANTED) {
                            allGranted = false;
                            break;
                        }
                    }
                    if (allGranted) {
                        setCameraAsked(true);
                        JSONObject p = new JSONObject();
                        p.put("ok", true);
                        p.put("granted", true);
                        p.put("cameraGranted", true);
                        p.put("mediaGranted", true);
                        p.put("locationGranted", true);
                        deliver(id, p);
                        return;
                    }
                    pendingMediaId = id;
                    mediaPermissionLauncher.launch(perms.toArray(new String[0]));
                } catch (Throwable t) {
                    pendingMediaId = null;
                    deliverError(id, "PERMISSION_ERROR", "申请媒体权限失败：" + describe(t));
                }
            });
        }

        /** 单独申请定位权限（供水印设置/拍照时按需调用） */
        @JavascriptInterface
        public void requestLocationPermission(final String id) {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !hasLocationPermission()) {
                        if (pendingLocationId != null) {
                            deliverError(id, "BUSY", "正在申请权限，请稍候");
                            return;
                        }
                        pendingLocationId = id;
                        pendingLocationAsPermission = true;
                        locationPermissionLauncher.launch(new String[]{
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                        });
                        return;
                    }
                    JSONObject p = new JSONObject();
                    p.put("ok", true);
                    p.put("granted", true);
                    deliver(id, p);
                } catch (Throwable t) {
                    pendingLocationId = null;
                    pendingLocationAsPermission = false;
                    deliverError(id, "PERMISSION_ERROR", "申请位置权限失败：" + describe(t));
                }
            });
        }

        /**
         * 获取当前位置：未授权先申请定位权限，授权后通过 LocationManager 获取单次定位，
         * 再经 Geocoder 逆地理编码返回地址 + 经纬度。
         */
        @JavascriptInterface
        public void getLocation(final String id) {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !hasLocationPermission()) {
                        if (pendingLocationId != null) {
                            deliverError(id, "BUSY", "正在申请权限，请稍候");
                            return;
                        }
                        pendingLocationId = id;
                        pendingLocationAsPermission = false;
                        locationPermissionLauncher.launch(new String[]{
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                        });
                        return;
                    }
                    startLocationLookup(id);
                } catch (Throwable t) {
                    deliverError(id, "LOCATION_ERROR", "获取位置失败：" + describe(t));
                }
            });
        }

        @JavascriptInterface
        public void takePicture(final String id) {
            runOnUiThread(() -> {
                try {
                    if (pendingCameraId != null) {
                        deliverError(id, "BUSY", "相机正在使用中，请稍候");
                        return;
                    }
                    pendingCameraId = id;
                    systemFallbackTried = false;
                    takePictureFile = null;

                    if (hasCameraPermission()) {
                        launchCameraActivity();
                        return;
                    }
                    // 已永久拒绝且询问过：弹“去设置”AlertDialog
                    if (hasAskedCamera() && !shouldShowCameraRationale()) {
                        pendingCameraId = null;
                        deliverError(id, "PERMISSION_DENIED",
                                "未授予相机权限，无法拍照。请点击“打开权限设置”或在系统设置中开启相机权限后重试");
                        showNeedCameraPermissionDialog();
                        return;
                    }
                    // 首次或可解释：请求运行时权限，授权成功后在回调里启动相机
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA);
                } catch (Throwable t) {
                    pendingCameraId = null;
                    deliverError(id, "CAMERA_ERROR", "打开相机失败：" + describe(t));
                }
            });
        }

        @JavascriptInterface
        public void pickImage(final String id) {
            runOnUiThread(() -> {
                try {
                    if (pendingGalleryId != null) {
                        deliverError(id, "BUSY", "正在选择图片，请稍候");
                        return;
                    }
                    pendingGalleryId = id;
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.setType("image/*");
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    try {
                        galleryLauncher.launch(Intent.createChooser(intent, "选择照片"));
                    } catch (ActivityNotFoundException e) {
                        pendingGalleryId = null;
                        deliverError(id, "GALLERY_ERROR", "未找到可用的相册/文件选择器应用");
                    }
                } catch (Throwable t) {
                    pendingGalleryId = null;
                    deliverError(id, "GALLERY_ERROR", "无法打开相册：" + describe(t));
                }
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(MainActivity.this::openSystemAppSettings);
        }

        /** 退出应用（JS 侧连续两次返回确认后也可主动调用） */
        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(MainActivity.this::exitApp);
        }

        /** 是否已永久拒绝相机权限（供 JS 判断是否显示“打开权限设置”） */
        @JavascriptInterface
        public boolean isCameraPermissionPermanentlyDenied() {
            return hasAskedCamera() && !hasCameraPermission() && !shouldShowCameraRationale();
        }

        /** 当前安全区（CSS 像素，JSON：{top,bottom,left,right}），页面启动时主动读取一次 */
        @JavascriptInterface
        public String getSafeInsets() {
            return safeAreaJson;
        }

        /**
         * 安装信息（JSON：{firstInstallTime,lastUpdateTime,versionCode,versionName}）。
         * 供前端判断是否为覆盖安装升级：lastUpdateTime 明显晚于 firstInstallTime 即为升级。
         */
        @JavascriptInterface
        public String getInstallInfo() {
            try {
                PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
                JSONObject o = new JSONObject();
                o.put("firstInstallTime", pi.firstInstallTime);
                o.put("lastUpdateTime", pi.lastUpdateTime);
                o.put("versionCode", pi.versionCode);
                o.put("versionName", pi.versionName);
                return o.toString();
            } catch (Throwable t) {
                return "{}";
            }
        }

        /**
         * 把图片（dataURL）保存到系统相册，返回 {ok,name,uri}。
         * Android 10+ 走 MediaStore 无需权限；Android 9- 如未授权 WRITE_EXTERNAL_STORAGE 会先弹权限申请。
         */
        @JavascriptInterface
        public void saveImageToGallery(final String id, final String dataUrl, final String fileName) {
            runOnUiThread(() -> {
                try {
                    if (dataUrl == null || !dataUrl.startsWith("data:image/") || !dataUrl.contains(",")) {
                        deliverError(id, "INVALID_IMAGE", "图片数据无效，无法保存");
                        return;
                    }
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                            && ContextCompat.checkSelfPermission(MainActivity.this,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                        if (pendingGallerySaveId != null) {
                            deliverError(id, "BUSY", "正在保存上一张图片，请稍候");
                            return;
                        }
                        pendingGallerySaveId = id;
                        pendingGallerySaveData = dataUrl;
                        pendingGallerySaveName = fileName;
                        try {
                            writeStorageLauncher.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE);
                        } catch (Throwable t) {
                            pendingGallerySaveId = null;
                            pendingGallerySaveData = null;
                            pendingGallerySaveName = null;
                            deliverError(id, "PERMISSION_ERROR", "申请存储权限失败：" + describe(t));
                        }
                        return;
                    }
                    startSaveImageToGallery(id, dataUrl, fileName);
                } catch (Throwable t) {
                    deliverError(id, "SAVE_ERROR", "保存到相册失败：" + describe(t));
                }
            });
        }

        /** 调起系统分享面板分享导出的 ZIP / .KC 文件（file:// 路径指向 App 缓存目录） */
        @JavascriptInterface
        public void shareFile(final String id, final String filePath, final String mimeType, final String title) {
            startShareFile(id, filePath, mimeType, title);
        }

        /** 外部打开（微信 / QQ）转存后的待处理文件信息；无则返回空串 */
        @JavascriptInterface
        public String peekIncomingFile() {
            String s = pendingIncomingJson;
            return s == null ? "" : s;
        }

        /** 网页读取后清除待处理文件，避免重复导入 */
        @JavascriptInterface
        public void clearIncomingFile() {
            pendingIncomingJson = null;
        }

        /** 用系统已安装的 CAD 看图应用打开缓存内的图纸文件（ACTION_VIEW + FileProvider） */
        @JavascriptInterface
        public void openDrawing(final String id, final String filePath, final String mimeType, final String title) {
            runOnUiThread(() -> startOpenDrawing(id, filePath, mimeType, title));
        }
    }
}
