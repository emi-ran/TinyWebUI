package com.cettek.peyk;

import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import android.view.inputmethod.InputContentInfo;
import android.webkit.WebMessage;
import android.webkit.WebView;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

final class PeykView extends WebView {
    static final Uri ORIGIN = Uri.parse("https://peyk.emirhanc.com");
    private static final int LIMIT = 12 * 1024 * 1024;
    private static final String[] TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"};
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final AtomicBoolean reading = new AtomicBoolean();
    private boolean closed;

    PeykView(Context context) { super(context); }

    static boolean trusted(Uri uri) {
        return uri != null && "https".equals(uri.getScheme())
            && ORIGIN.getEncodedAuthority().equals(uri.getEncodedAuthority());
    }

    @Override public InputConnection onCreateInputConnection(EditorInfo out) {
        InputConnection base = super.onCreateInputConnection(out);
        if (base == null || getUrl() == null || !trusted(Uri.parse(getUrl()))) return base;
        out.contentMimeTypes = TYPES.clone();
        return new InputConnectionWrapper(base, false) {
            @Override public boolean commitContent(InputContentInfo info, int flags, Bundle opts) {
                if (info == null || !"content".equals(info.getContentUri().getScheme())) return false;
                if (!reading.compareAndSet(false, true)) return false;
                boolean grant = (flags & InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0;
                try {
                    if (grant) info.requestPermission();
                } catch (SecurityException denied) {
                    reading.set(false);
                    return false;
                }
                String id = UUID.randomUUID().toString();
                post(() -> prepare(info, grant, id));
                return true;
            }
        };
    }

    private void prepare(InputContentInfo info, boolean grant, String id) {
        if (closed) { release(info, grant); return; }
        evaluateJavascript("window.__peykAttach?.('" + id + "')", ready -> {
            if (closed || !"true".equals(ready)) {
                release(info, grant);
                if (!closed) toast(getContext().getString(R.string.toast_tap_message_box));
                return;
            }
            worker.execute(() -> {
                try {
                    String data = readImage(info.getContentUri());
                    post(() -> {
                        if (!closed) postWebMessage(new WebMessage(id + ":" + data), ORIGIN);
                    });
                } catch (IOException | SecurityException | IllegalArgumentException e) {
                    post(() -> { if (!closed) toast(getContext().getString(R.string.toast_image_unreadable)); });
                } finally {
                    release(info, grant);
                }
            });
        });
    }

    private void release(InputContentInfo info, boolean grant) {
        try { if (grant) info.releasePermission(); }
        finally { reading.set(false); }
    }

    private String readImage(Uri uri) throws IOException {
        try (InputStream stream = getContext().getContentResolver().openInputStream(uri);
             ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            if (stream == null) throw new IOException();
            byte[] block = new byte[16384];
            for (int n; (n = stream.read(block)) != -1;) {
                if (buffer.size() + n > LIMIT) throw new IOException();
                buffer.write(block, 0, n);
            }
            byte[] bytes = buffer.toByteArray();
            android.graphics.BitmapFactory.Options bounds = new android.graphics.BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            for (String type : TYPES) {
                if (type.equals(bounds.outMimeType) && bounds.outWidth > 0 && bounds.outHeight > 0)
                    return type + "," + Base64.encodeToString(bytes, Base64.NO_WRAP);
            }
            throw new IOException();
        }
    }

    private void toast(String message) {
        Toast.makeText(getContext(), message, Toast.LENGTH_SHORT).show();
    }

    @Override public void destroy() {
        closed = true;
        worker.shutdown();
        super.destroy();
    }
}
