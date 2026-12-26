package com.gcxc.pro;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraControl;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.Preview;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import java.io.File;

/**
 * 应用内原生相机页面（CameraX 实现）。
 *
 * 预览：PreviewView（COMPATIBLE 模式，兼容华为 HarmonyOS / 小米 MIUI 等国产 ROM）
 * 拍照：ImageCapture 直接输出 JPEG；若 CameraX 初始化或绑定失败，自动退回系统相机 Intent
 * （带 FileProvider 输出路径），双重保险。
 *
 * 成功：RESULT_OK，Intent 里 EXTRA_PATH 为照片文件绝对路径
 * 失败：RESULT_CANCELED，Intent 里 EXTRA_ERROR 为错误说明（用户主动取消时为空）
 */
public class CameraActivity extends ComponentActivity {

    private static final String TAG = "GcCamera";
    public static final String EXTRA_PATH = "path";
    public static final String EXTRA_ERROR = "error";

    private FrameLayout root;
    private PreviewView previewView;
    private Button shutterBtn;
    private TextView switchBtn;
    private TextView flashBtn;
    private TextView hintView;
    private TextView cancelBtn;
    private LinearLayout bottomBar;

    private ProcessCameraProvider cameraProvider;
    private ImageCapture imageCapture;
    private Camera camera;
    private int facing = CameraSelector.LENS_FACING_BACK;
    private boolean taking = false;
    private boolean bound = false;
    private boolean fellBack = false;
    private boolean flashOn = false;
    private boolean hasFlash = false;

    private ActivityResultLauncher<String> permissionLauncher;
    private ActivityResultLauncher<Intent> sysCameraLauncher;
    private String sysOutputPath = null;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            applyImmersiveFullscreen();

            // 权限申请回调：必须在 onCreate 中注册
            permissionLauncher = registerForActivityResult(
                    new ActivityResultContracts.RequestPermission(),
                    granted -> {
                        if (granted) {
                            startCamera();
                        } else {
                            finishWithError("未授予相机权限。请到 系统设置 → 应用 → 清单相机 → 权限 中开启相机权限后重试");
                        }
                    });

            // 系统相机兜底回调
            sysCameraLauncher = registerForActivityResult(
                    new ActivityResultContracts.StartActivityForResult(),
                    result -> {
                        if (result.getResultCode() == RESULT_OK && sysOutputPath != null
                                && new File(sysOutputPath).length() > 0) {
                            Intent res = new Intent();
                            res.putExtra(EXTRA_PATH, sysOutputPath);
                            setResult(RESULT_OK, res);
                            finish();
                        } else {
                            finishWithError("系统相机未返回照片，请重试");
                        }
                    });

            buildUi();
        } catch (Throwable t) {
            finishWithError("相机页面初始化失败：" + describe(t));
            return;
        }
        requestPermissionIfNeeded();
    }

    // ==================== 沉浸式全屏 ====================

    private void applyImmersiveFullscreen() {
        try {
            Window window = getWindow();
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
            window.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.BLACK));
            WindowCompat.setDecorFitsSystemWindows(window, false);
            hideSystemBars();
        } catch (Throwable t) {
            Log.w(TAG, "applyImmersiveFullscreen failed", t);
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

    private void buildUi() {
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        previewView = new PreviewView(this);
        previewView.setScaleType(PreviewView.ScaleType.FILL_CENTER);
        previewView.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        root.addView(previewView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));

        // 顶部：取消
        TextView cancelTop = new TextView(this);
        cancelBtn = cancelTop;
        cancelTop.setText("✕ 取消");
        cancelTop.setTextColor(Color.WHITE);
        cancelTop.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        cancelTop.setPadding(dp(18), dp(16), dp(18), dp(16));
        cancelTop.setBackgroundColor(0x55000000);
        cancelTop.setOnClickListener(v -> cancel());
        root.addView(cancelTop, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.TOP | Gravity.START));

        // 中间提示
        hintView = new TextView(this);
        hintView.setText("正在打开相机…");
        hintView.setTextColor(0xFFEEEEEE);
        hintView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        hintView.setGravity(Gravity.CENTER);
        hintView.setPadding(dp(12), dp(6), dp(12), dp(6));
        hintView.setBackgroundColor(0x55000000);
        root.addView(hintView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

        // 底部：切换镜头 / 快门
        LinearLayout bottom = new LinearLayout(this);
        bottomBar = bottom;
        bottom.setOrientation(LinearLayout.HORIZONTAL);
        bottom.setGravity(Gravity.CENTER_VERTICAL);
        bottom.setBackgroundColor(0x77000000);
        bottom.setPadding(dp(16), dp(16), dp(16), dp(16));

        switchBtn = new TextView(this);
        switchBtn.setText("切换镜头");
        switchBtn.setTextColor(Color.WHITE);
        switchBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        switchBtn.setGravity(Gravity.CENTER);
        switchBtn.setPadding(dp(8), dp(12), dp(8), dp(12));
        switchBtn.setVisibility(View.INVISIBLE);
        switchBtn.setOnClickListener(v -> switchCamera());
        bottom.addView(switchBtn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        shutterBtn = new Button(this);
        shutterBtn.setText("拍 照");
        shutterBtn.setAllCaps(false);
        shutterBtn.setTextColor(Color.WHITE);
        shutterBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        shutterBtn.setPadding(dp(34), dp(16), dp(34), dp(16));
        shutterBtn.setEnabled(false);
        shutterBtn.setOnClickListener(v -> takePhoto());
        bottom.addView(shutterBtn, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        flashBtn = new TextView(this);
        flashBtn.setText("⚡ 闪光灯 关");
        flashBtn.setTextColor(Color.WHITE);
        flashBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        flashBtn.setGravity(Gravity.CENTER);
        flashBtn.setPadding(dp(6), dp(12), dp(6), dp(12));
        flashBtn.setVisibility(View.INVISIBLE);
        flashBtn.setOnClickListener(v -> toggleFlash());
        bottom.addView(flashBtn, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        root.addView(bottom, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));

        setContentView(root);

        // 全屏后按刘海/挖孔与底部手势区给控件留白（预览画面仍铺满全屏）
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            try {
                Insets cut = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
                Insets status = insets.getInsets(WindowInsetsCompat.Type.statusBars());
                Insets nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars());
                Insets gesture = insets.getInsets(WindowInsetsCompat.Type.mandatorySystemGestures());
                int top = Math.max(cut.top, status.top);
                int bottomInset = Math.max(Math.max(cut.bottom, nav.bottom), gesture.bottom);
                if (cancelBtn != null) {
                    cancelBtn.setPadding(dp(18), dp(16) + top, dp(18), dp(16));
                }
                if (bottomBar != null) {
                    bottomBar.setPadding(dp(16), dp(16), dp(16), dp(16) + bottomInset);
                }
            } catch (Throwable ignored) {
            }
            return insets;
        });
        ViewCompat.requestApplyInsets(root);
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    private void requestPermissionIfNeeded() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED) {
            startCamera();
        } else {
            try {
                permissionLauncher.launch(Manifest.permission.CAMERA);
            } catch (Throwable t) {
                finishWithError("申请相机权限失败：" + describe(t));
            }
        }
    }

    // ==================== CameraX ====================

    private void startCamera() {
        showHint("正在打开相机…");
        try {
            com.google.common.util.concurrent.ListenableFuture<ProcessCameraProvider> future =
                    ProcessCameraProvider.getInstance(this);
            future.addListener(() -> {
                if (isFinishing() || isDestroyed()) return;
                try {
                    cameraProvider = future.get();
                    bindCamera();
                } catch (Throwable e) {
                    Log.e(TAG, "CameraX init failed", e);
                    fallbackOrFail("相机初始化失败：" + describe(e));
                }
            }, ContextCompat.getMainExecutor(this));
        } catch (Throwable e) {
            Log.e(TAG, "getInstance failed", e);
            fallbackOrFail("相机初始化失败：" + describe(e));
        }
    }

    private void bindCamera() {
        if (cameraProvider == null || isFinishing() || isDestroyed()) return;
        try {
            cameraProvider.unbindAll();
            bound = false;

            Preview preview = new Preview.Builder().build();
            preview.setSurfaceProvider(previewView.getSurfaceProvider());

            imageCapture = new ImageCapture.Builder()
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY)
                    .setTargetRotation(getWindowManager().getDefaultDisplay().getRotation())
                    .build();

            CameraSelector wanted = facing == CameraSelector.LENS_FACING_FRONT
                    ? CameraSelector.DEFAULT_FRONT_CAMERA
                    : CameraSelector.DEFAULT_BACK_CAMERA;

            boolean hasWanted = safeHasCamera(wanted);
            if (!hasWanted) {
                facing = facing == CameraSelector.LENS_FACING_FRONT
                        ? CameraSelector.LENS_FACING_BACK
                        : CameraSelector.LENS_FACING_FRONT;
                wanted = facing == CameraSelector.LENS_FACING_FRONT
                        ? CameraSelector.DEFAULT_FRONT_CAMERA
                        : CameraSelector.DEFAULT_BACK_CAMERA;
            }

            try {
                camera = cameraProvider.bindToLifecycle(this, wanted, preview, imageCapture);
            } catch (Throwable e) {
                Log.e(TAG, "bindToLifecycle failed", e);
                fallbackOrFail("无法打开摄像头：" + describe(e));
                return;
            }

            bound = true;
            taking = false;
            if (shutterBtn != null) {
                shutterBtn.setEnabled(true);
                shutterBtn.setText("拍 照");
            }
            if (hintView != null) hintView.setVisibility(View.GONE);
            boolean hasFront = safeHasCamera(CameraSelector.DEFAULT_FRONT_CAMERA);
            boolean hasBack = safeHasCamera(CameraSelector.DEFAULT_BACK_CAMERA);
            if (switchBtn != null) {
                switchBtn.setVisibility((hasFront && hasBack) ? View.VISIBLE : View.INVISIBLE);
            }

            // 闪光灯：仅带闪光灯单元的摄像头显示开关，切换镜头后同步状态
            boolean flashUnit = false;
            try {
                if (camera != null && camera.getCameraInfo() != null) {
                    flashUnit = camera.getCameraInfo().hasFlashUnit();
                }
            } catch (Throwable t) {
                Log.e(TAG, "query flash unit failed", t);
            }
            hasFlash = flashUnit;
            if (flashBtn != null) {
                flashBtn.setVisibility(hasFlash ? View.VISIBLE : View.INVISIBLE);
            }
            applyFlashState();
        } catch (Throwable e) {
            Log.e(TAG, "bindCamera failed", e);
            fallbackOrFail("无法打开摄像头：" + describe(e));
        }
    }

    private boolean safeHasCamera(CameraSelector selector) {
        try {
            return cameraProvider != null && cameraProvider.hasCamera(selector);
        } catch (Throwable e) {
            return false;
        }
    }

    private void switchCamera() {
        if (!bound || taking) return;
        facing = facing == CameraSelector.LENS_FACING_BACK
                ? CameraSelector.LENS_FACING_FRONT
                : CameraSelector.LENS_FACING_BACK;
        bindCamera();
    }

    // ==================== 闪光灯 ====================

    private void toggleFlash() {
        if (!bound || !hasFlash) {
            showHint("当前摄像头不支持闪光灯");
            return;
        }
        flashOn = !flashOn;
        applyFlashState();
        showFlashHint(flashOn ? "闪光灯已开启" : "闪光灯已关闭");
    }

    /** 同步闪光灯状态：优先用 CameraControl 手电筒常亮补光，同时设置拍照闪光灯模式兜底 */
    private void applyFlashState() {
        boolean on = hasFlash && flashOn;
        boolean torchOk = false;
        if (camera != null) {
            try {
                CameraControl control = camera.getCameraControl();
                control.enableTorch(on);
                torchOk = on;
            } catch (Throwable t) {
                Log.e(TAG, "enableTorch failed", t);
                torchOk = false;
            }
        }
        if (imageCapture != null) {
            try {
                // 手电筒已常亮时拍照由常亮补光；未生效时改用拍照瞬间闪光灯
                imageCapture.setFlashMode(on && !torchOk
                        ? ImageCapture.FLASH_MODE_ON
                        : ImageCapture.FLASH_MODE_OFF);
            } catch (Throwable t) {
                Log.e(TAG, "setFlashMode failed", t);
            }
        }
        if (flashBtn != null) {
            flashBtn.setText(flashOn ? "⚡ 闪光灯 开" : "⚡ 闪光灯 关");
            flashBtn.setTextColor(flashOn ? 0xFFFFD54F : Color.WHITE);
        }
    }

    /** 闪光灯切换的短暂提示，1.5 秒后隐藏（不影响错误提示常驻） */
    private void showFlashHint(String msg) {
        showHint(msg);
        mainHandler.postDelayed(() -> {
            if (!isFinishing() && !isDestroyed() && hintView != null && msg.contentEquals(hintView.getText())) {
                hintView.setVisibility(View.GONE);
            }
        }, 1500);
    }

    private void takePhoto() {
        if (!bound || taking || imageCapture == null) return;
        taking = true;
        if (shutterBtn != null) {
            shutterBtn.setEnabled(false);
            shutterBtn.setText("拍摄中…");
        }
        try {
            File dir = new File(getCacheDir(), "camera");
            if (!dir.exists()) dir.mkdirs();
            final File out = new File(dir, "cap_" + System.currentTimeMillis() + ".jpg");
            ImageCapture.OutputFileOptions options =
                    new ImageCapture.OutputFileOptions.Builder(out).build();
            imageCapture.takePicture(options, ContextCompat.getMainExecutor(this),
                    new ImageCapture.OnImageSavedCallback() {
                        @Override
                        public void onImageSaved(@NonNull ImageCapture.OutputFileResults outputFileResults) {
                            if (isFinishing() || isDestroyed()) return;
                            Intent res = new Intent();
                            res.putExtra(EXTRA_PATH, out.getAbsolutePath());
                            setResult(RESULT_OK, res);
                            finish();
                        }

                        @Override
                        public void onError(@NonNull ImageCaptureException exception) {
                            Log.e(TAG, "takePicture failed", exception);
                            taking = false;
                            if (shutterBtn != null) {
                                shutterBtn.setEnabled(true);
                                shutterBtn.setText("拍 照");
                            }
                            showHint("拍照失败：" + exception.getMessage());
                        }
                    });
        } catch (Throwable e) {
            Log.e(TAG, "takePhoto failed", e);
            taking = false;
            if (shutterBtn != null) {
                shutterBtn.setEnabled(true);
                shutterBtn.setText("拍 照");
            }
            showHint("拍照失败：" + describe(e));
        }
    }

    // ==================== 系统相机兜底 ====================

    private void fallbackOrFail(String cause) {
        if (fellBack) {
            // 已退回系统相机流程：忽略 CameraX 的后续失败回调，避免提前关闭页面/抢占系统相机
            Log.w(TAG, "fallbackOrFail ignored (already fell back): " + cause);
            return;
        }
        if (isFinishing() || isDestroyed()) return;
        fellBack = true;
        try {
            File dir = new File(getCacheDir(), "camera");
            if (!dir.exists()) dir.mkdirs();
            File out = new File(dir, "sys_" + System.currentTimeMillis() + ".jpg");
            sysOutputPath = out.getAbsolutePath();
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", out);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            sysCameraLauncher.launch(intent);
        } catch (Throwable t) {
            Log.e(TAG, "fallback system camera failed", t);
            finishWithError(cause + "；备用系统相机也失败：" + describe(t));
        }
    }

    private String describe(Throwable e) {
        if (e == null) return "未知错误";
        String msg = e.getMessage();
        return e.getClass().getSimpleName() + (msg == null || msg.isEmpty() ? "" : "：" + msg);
    }

    private void showHint(String msg) {
        if (hintView != null) {
            hintView.setText(msg);
            hintView.setVisibility(View.VISIBLE);
        }
    }

    private void cancel() {
        setResult(RESULT_CANCELED);
        finish();
    }

    private void finishWithError(String msg) {
        Intent res = new Intent();
        res.putExtra(EXTRA_ERROR, msg);
        setResult(RESULT_CANCELED, res);
        finish();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        mainHandler.removeCallbacksAndMessages(null);
        try {
            if (cameraProvider != null) cameraProvider.unbindAll();
        } catch (Throwable ignored) {
        }
        bound = false;
    }

    @Override
    public void onBackPressed() {
        cancel();
    }
}
