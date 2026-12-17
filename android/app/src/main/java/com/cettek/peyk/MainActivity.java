package com.cettek.peyk;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.view.MotionEvent;
import android.view.WindowInsetsAnimation;
import android.view.inputmethod.InputMethodManager;
import android.webkit.*;
import android.window.OnBackInvokedDispatcher;
import java.io.InputStream;
import java.util.List;
import java.util.Scanner;

public final class MainActivity extends Activity {
    private static final int PICK = 10;
    private static final int MIC = 43;
    private static final String RECORD = android.Manifest.permission.RECORD_AUDIO;
    private PermissionRequest pendingMic;
    private boolean micPrompt;
    private PeykView web;
    private DocumentSave downloads;
    private Uri photo;
    private java.io.File outputPhoto;

    private boolean startPhoto() {
        try {
            java.io.File dir = new java.io.File(getCacheDir(), "photos");
            if (!dir.isDirectory() && !dir.mkdirs()) return false;
            outputPhoto = java.io.File.createTempFile("capture-", ".jpg", dir);
            photo = androidx.core.content.FileProvider.getUriForFile(this, getPackageName() + ".photos", outputPhoto);
            Intent capture = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(android.provider.MediaStore.EXTRA_OUTPUT, photo)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            capture.setClipData(android.content.ClipData.newRawUri("photo", photo));
            startActivityForResult(capture, PICK);
            return true;
        } catch (java.io.IOException | RuntimeException e) {
            finishPhoto(false);
            return false;
        }
    }

    private Uri[] finishPhoto(boolean ok) {
        if (photo != null) revokeUriPermission(photo, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        Uri[] result = ok && photo != null && outputPhoto.length() > 0 ? new Uri[]{photo} : null;
        if (result == null && outputPhoto != null) outputPhoto.delete();
        photo = null;
        outputPhoto = null;
        return result;
    }

    private boolean trustedMic(PermissionRequest request) {
        String url = web.getUrl();
        return !isFinishing() && !isDestroyed() && url != null
            && PeykView.trusted(Uri.parse(url)) && PeykView.trusted(request.getOrigin());
    }

    private void finishMic(boolean allowed) {
        PermissionRequest request = pendingMic;
        pendingMic = null;
        if (request == null) return;
        if (allowed && trustedMic(request)) request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        else request.deny();
    }
    private AnswerNotifications notifications;
    private ValueCallback<Uri[]> chooser;
    private boolean keyboardPending = true;
    private boolean keyboardMoving;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        web = new PeykView(this);
        web.setOnTouchListener((view, event) -> {
            // Once the user touches the page, the keyboard is theirs to open.
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) keyboardPending = false;
            return false;
        });
        root.addView(web);
        web.setBackgroundColor(0xff0d101a);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                // While the keyboard slides, the animation below sets the room frame by frame.
                if (!keyboardMoving) pad(view, insets);
                return WindowInsets.CONSUMED;
            });
            root.setWindowInsetsAnimationCallback(new WindowInsetsAnimation.Callback(
                    WindowInsetsAnimation.Callback.DISPATCH_MODE_STOP) {
                @Override public void onPrepare(WindowInsetsAnimation animation) {
                    if ((animation.getTypeMask() & WindowInsets.Type.ime()) != 0) keyboardMoving = true;
                }

                @Override public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
                    if (keyboardMoving) pad(root, insets);
                    return insets;
                }

                @Override public void onEnd(WindowInsetsAnimation animation) {
                    if ((animation.getTypeMask() & WindowInsets.Type.ime()) == 0) return;
                    keyboardMoving = false;
                    root.requestApplyInsets();
                }
            });
        }
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        String script;
        try (InputStream input = getResources().openRawResource(R.raw.attach);
             Scanner scanner = new Scanner(input, "UTF-8")) {
            script = scanner.useDelimiter("\\A").next();
        } catch (java.io.IOException e) { throw new IllegalStateException(e); }

        downloads = new DocumentSave(this, web);
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                downloads.reset();
                finishMic(false);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (PeykView.trusted(uri)) return false;
                if (request.isForMainFrame() && request.hasGesture()
                        && ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) { }
                }
                return true;
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (!PeykView.trusted(Uri.parse(url))) return;
                view.evaluateJavascript(script, null);
                openKeyboard(40);
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame() || isFinishing() || isDestroyed()) return;
                new AlertDialog.Builder(MainActivity.this).setMessage(getString(R.string.error_connect))
                    .setPositiveButton(getString(R.string.action_retry), (dialog, which) -> view.loadUrl(PeykView.ORIGIN.toString()))
                    .setNegativeButton(getString(R.string.action_close), (dialog, which) -> finish()).show();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                String[] resources = request.getResources();
                if (micPrompt || resources.length != 1 || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])
                        || !trustedMic(request)) {
                    request.deny();
                    return;
                }
                pendingMic = request;
                if (checkSelfPermission(RECORD) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    finishMic(true);
                } else {
                    micPrompt = true;
                    requestPermissions(new String[]{RECORD}, MIC);
                }
            }

            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingMic == request) pendingMic = null;
            }

            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (chooser != null || view.getUrl() == null || !PeykView.trusted(Uri.parse(view.getUrl()))) return false;
                chooser = callback;
                if (params.isCaptureEnabled() && java.util.Arrays.stream(params.getAcceptTypes())
                        .anyMatch(type -> type.startsWith("image/")) && startPhoto()) return true;
                Intent pick = params.createIntent().addCategory(Intent.CATEGORY_OPENABLE)
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(pick, PICK); }
                catch (ActivityNotFoundException e) { complete(null); }
                return true;
            }
        });
        notifications = new AnswerNotifications(this, web);
        setContentView(root);
        web.requestFocus();
        web.loadUrl(chatUrl(getIntent()));
    }

    @android.annotation.TargetApi(30)
    private static void pad(android.view.View view, WindowInsets insets) {
        var bars = insets.getInsets(WindowInsets.Type.systemBars()
            | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
    }

    // The page can focus the message box on first open, but only the app can raise the keyboard
    // without a touch. The web client marks the box of a blank chat once it is ready, so look
    // for that mark for a while.
    private void openKeyboard(int attempts) {
        if (!keyboardPending || attempts <= 0 || isFinishing() || isDestroyed()) return;
        web.evaluateJavascript("document.activeElement?.matches('[data-start-keyboard]') === true", focused -> {
            if (!keyboardPending || isFinishing() || isDestroyed()) return;
            if ("true".equals(focused) && web.hasWindowFocus()) {
                keyboardPending = false;
                web.requestFocus();
                getSystemService(InputMethodManager.class).showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
            } else web.postDelayed(() -> openKeyboard(attempts - 1), 150);
        });
    }

    private String chatUrl(Intent intent) {
        String id = intent.getStringExtra("chatId");
        if (id == null || id.trim().isEmpty() || id.length() > 256) return PeykView.ORIGIN.toString();
        return PeykView.ORIGIN.buildUpon().path("/").appendQueryParameter("chat", id).build().toString();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.hasExtra("chatId")) {
            setIntent(intent);
            web.loadUrl(chatUrl(intent));
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        if (code == MIC) {
            micPrompt = false;
            finishMic(names.length == 1 && RECORD.equals(names[0]) && results.length == 1
                && results[0] == android.content.pm.PackageManager.PERMISSION_GRANTED);
        }
        if (code == AnswerNotifications.REQUEST) notifications.permissionResult();
    }

    private void complete(Uri[] files) {
        ValueCallback<Uri[]> callback = chooser;
        chooser = null;
        if (callback != null) callback.onReceiveValue(files);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == DocumentSave.SAVE) {
            downloads.result(result == RESULT_OK && data != null ? data.getData() : null);
            return;
        }
        if (code != PICK) return;
        if (photo != null) {
            complete(finishPhoto(result == RESULT_OK));
            return;
        }
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                files = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) files = new Uri[]{data.getData()};
        }
        if (files != null) for (Uri uri : files) {
            if (uri == null || !"content".equals(uri.getScheme())) { complete(null); return; }
        }
        complete(files);
    }

    private void back() {
        if (web.canGoBack()) web.goBack();
        else finish();
    }

    @Override public void onBackPressed() { back(); }

    @Override protected void onPause() {
        CookieManager.getInstance().flush();
        web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override protected void onDestroy() {
        complete(null);
        if (web.getParent() instanceof android.view.ViewGroup parent) parent.removeView(web);
        finishMic(false);
        finishPhoto(false);
        downloads.destroy();
        web.destroy();
        super.onDestroy();
    }
}