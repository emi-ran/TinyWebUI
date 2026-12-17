package com.cettek.peyk;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;
import androidx.webkit.*;
import java.io.*;
import java.util.Collections;
import java.util.concurrent.*;

final class DocumentSave {
    static final int SAVE = 45;
    private final Activity activity;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private JavaScriptReplyProxy picker;
    private OutputStream out; // accessed on io only
    private boolean active, writing;

    DocumentSave(Activity activity, PeykView view) {
        this.activity = activity;
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return;
        WebViewCompat.addWebMessageListener(view, "peykSave", Collections.singleton(PeykView.ORIGIN.toString()),
            (web, msg, origin, main, reply) -> {
                if (!main || !PeykView.trusted(origin) || io.isShutdown()) return;
                String text = msg.getType() == WebMessageCompat.TYPE_STRING ? msg.getData() : null;
                if ("abort".equals(text)) { reset(); error(); return; }
                if (text != null && text.startsWith("save:") && !active && picker == null) {
                    String name = text.substring(5).replace('/', '_').replace((char)92, '_').replaceAll("[\\p{Cntrl}]", "_");
                    picker = reply;
                    try {
                        activity.startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream")
                            .putExtra(Intent.EXTRA_TITLE, name.substring(0, Math.min(180, name.length()))), SAVE);
                    } catch (RuntimeException e) { picker = null; reply.postMessage("error"); }
                    return;
                }
                if (!active || writing) { reply.postMessage("cancel"); return; }
                if ("end".equals(text)) transfer(reply, null, null);
                else if (msg.getType() == WebMessageCompat.TYPE_ARRAY_BUFFER && msg.getArrayBuffer().length <= 65536)
                    transfer(reply, null, msg.getArrayBuffer());
                else reply.postMessage("error");
            });
    }

    void result(Uri uri) {
        JavaScriptReplyProxy reply = picker;
        picker = null;
        if (reply == null) return;
        if (uri == null || !"content".equals(uri.getScheme())) { reply.postMessage("cancel"); return; }
        active = true;
        transfer(reply, uri, null);
    }

    private int generation;
    private void transfer(JavaScriptReplyProxy reply, Uri uri, byte[] bytes) {
        writing = true;
        int current = generation;
        io.execute(() -> {
            boolean ok;
            try {
                if (uri != null) {
                    out = activity.getContentResolver().openOutputStream(uri, "wt");
                    if (out == null) throw new IOException();
                } else if (bytes != null) out.write(bytes);
                else { out.close(); out = null; }
                ok = true;
            } catch (IOException | RuntimeException e) { closeStream(); ok = false; }
            boolean success = ok;
            activity.runOnUiThread(() -> {
                if (generation != current) return;
                writing = false;
                active = success && (uri != null || bytes != null);
                reply.postMessage(success ? "ok" : "error");
            });
        });
    }

    private void error() { Toast.makeText(activity, R.string.save_failed, Toast.LENGTH_SHORT).show(); }
    private void closeStream() {
        try { if (out != null) out.close(); } catch (IOException ignored) { }
        out = null;
    }
    void reset() {
        generation++;
        picker = null;
        active = writing = false;
        if (!io.isShutdown()) io.execute(this::closeStream);
    }
    void destroy() { reset(); io.shutdown(); }
}
