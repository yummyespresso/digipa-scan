package app.digipa.scan;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;

/**
 * DigiPA Scan für Android: zeigt die Web-App https://digipa-scan.netlify.app in einer eigenen App.
 * Die App erlaubt der Seite die Kamera selbst (Android fragt nur einmal) und gibt fertige Scans an das
 * normale Teilen-Menü weiter (z. B. OneDrive). Sonst lädt sie keine fremden Seiten.
 */
public class MainActivity extends Activity {
    static final String START = "https://digipa-scan.netlify.app/";
    static final String HOST = "digipa-scan.netlify.app";
    static final String AUTHORITY = "app.digipa.scan.files";
    static final int REQ_CAM_PERM = 1, REQ_FILE = 2;

    WebView web;
    PermissionRequest pendingPerm;
    ValueCallback<Uri[]> pendingFiles;
    WebChromeClient.FileChooserParams pendingParams;
    Uri photoUri;
    boolean pendingCameraChooser;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.WHITE);
        setContentView(web);

        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setAllowFileAccess(false);
        ws.setAllowContentAccess(false);
        ws.setSupportMultipleWindows(false);
        ws.setUserAgentString(ws.getUserAgentString() + " DigiPAScanAndroid/" + BuildConfigVersion.NAME);

        web.addJavascriptInterface(new Bridge(), "DigiPAAndroid");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("https".equals(u.getScheme()) && HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) showOffline();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                Uri origin = request.getOrigin();
                boolean ours = origin != null && HOST.equals(origin.getHost());
                boolean onlyVideo = true;
                for (String r : request.getResources()) if (!PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) onlyVideo = false;
                if (!ours || !onlyVideo) { request.deny(); return; }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.getResources());
                } else {
                    pendingPerm = request;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAM_PERM);
                }
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                pendingParams = params;
                if (params.isCaptureEnabled()) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        pendingCameraChooser = true;
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAM_PERM);
                        return true;
                    }
                    openCamera();
                } else {
                    openGallery(params);
                }
                return true;
            }
        });

        if (saved != null) web.restoreState(saved);
        else web.loadUrl(START);
    }

    void openCamera() {
        try {
            File dir = new File(getCacheDir(), "photos");
            dir.mkdirs();
            File f = new File(dir, "foto_" + System.currentTimeMillis() + ".jpg");
            photoUri = FileProvider.getUriForFile(this, AUTHORITY, f);
            Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            i.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
            i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(i, REQ_FILE);
        } catch (Exception e) {
            photoUri = null;
            finishFiles(null);
        }
    }

    void openGallery(WebChromeClient.FileChooserParams params) {
        photoUri = null;
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("image/*");
        if (params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try { startActivityForResult(i, REQ_FILE); } catch (ActivityNotFoundException e) { finishFiles(null); }
    }

    void finishFiles(Uri[] result) {
        if (pendingFiles != null) pendingFiles.onReceiveValue(result);
        pendingFiles = null;
        pendingParams = null;
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req != REQ_FILE) { super.onActivityResult(req, res, data); return; }
        if (res != RESULT_OK) { finishFiles(null); return; }
        if (photoUri != null) { finishFiles(new Uri[]{photoUri}); photoUri = null; return; }
        ArrayList<Uri> list = new ArrayList<>();
        if (data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) for (int k = 0; k < clip.getItemCount(); k++) list.add(clip.getItemAt(k).getUri());
            else if (data.getData() != null) list.add(data.getData());
        }
        finishFiles(list.isEmpty() ? null : list.toArray(new Uri[0]));
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        if (req != REQ_CAM_PERM) return;
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (pendingPerm != null) {
            if (ok) pendingPerm.grant(pendingPerm.getResources()); else pendingPerm.deny();
            pendingPerm = null;
        }
        if (pendingCameraChooser) {
            pendingCameraChooser = false;
            if (ok) openCamera(); else finishFiles(null);
        }
    }

    void showOffline() {
        String html = "<!doctype html><html lang=de><meta name=viewport content='width=device-width,initial-scale=1'>"
            + "<body style='font-family:sans-serif;padding:24px;color:#323232'>"
            + "<h2 style='color:#D40511'>Keine Verbindung</h2>"
            + "<p>DigiPA Scan braucht beim ersten Start Internet. Danach geht Scannen auch offline.</p>"
            + "<p><a href='" + START + "' style='display:inline-block;background:#D40511;color:#fff;padding:12px 20px;border-radius:4px;text-decoration:none'>Erneut versuchen</a></p></body></html>";
        web.loadDataWithBaseURL(START, html, "text/html", "utf-8", START);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.digipaBack ? window.digipaBack() : false)", value -> {
            if (!"true".equals(value)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() { super.onPause(); web.onPause(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    /** Wird von scan.js aufgerufen (window.DigiPAAndroid). */
    class Bridge {
        @JavascriptInterface
        public String version() { return BuildConfigVersion.NAME; }

        @JavascriptInterface
        public void shareFiles(String json) {
            try {
                JSONArray arr = new JSONArray(json);
                File dir = new File(getCacheDir(), "share");
                dir.mkdirs();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) f.delete();
                ArrayList<Uri> uris = new ArrayList<>();
                for (int k = 0; k < arr.length(); k++) {
                    JSONObject o = arr.getJSONObject(k);
                    String name = new File(o.getString("name")).getName();
                    if (!name.toLowerCase().endsWith(".pdf")) name = name + ".pdf";
                    File f = new File(dir, name);
                    try (FileOutputStream out = new FileOutputStream(f)) { out.write(Base64.decode(o.getString("b64"), Base64.DEFAULT)); }
                    uris.add(FileProvider.getUriForFile(MainActivity.this, AUTHORITY, f));
                }
                if (uris.isEmpty()) return;
                Intent send;
                if (uris.size() == 1) {
                    send = new Intent(Intent.ACTION_SEND);
                    send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
                } else {
                    send = new Intent(Intent.ACTION_SEND_MULTIPLE);
                    send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                }
                send.setType("application/pdf");
                ClipData clip = ClipData.newRawUri("", uris.get(0));
                for (int k = 1; k < uris.size(); k++) clip.addItem(new ClipData.Item(uris.get(k)));
                send.setClipData(clip);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, "Scan senden an …");
                runOnUiThread(() -> startActivity(chooser));
            } catch (Exception e) {
                runOnUiThread(() -> web.evaluateJavascript("window.dispatchEvent(new CustomEvent('digipa-share-error'))", null));
            }
        }
    }
}
