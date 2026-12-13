package dev.jaxrene.folofree;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

public final class ReaderActivity extends Activity {
    private static final int IMPORT = 1, EXPORT = 2;
    private WebView web;
    private String origin;
    private Button retry;
    private ValueCallback<Uri[]> pending;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        origin = getString(R.string.origin);
        if (origin.isEmpty()) {
            origin = getPreferences(MODE_PRIVATE).getString("origin", "");
            if (origin.isEmpty()) {
                chooseServer();
                return;
            }
        }
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.WHITE);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        web = new WebView(this);
        root.addView(web);
        retry = new Button(this);
        retry.setText("暂时无法连接阅读器，点击重试");
        retry.setVisibility(View.GONE);
        retry.setOnClickListener(v -> {
            retry.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
            web.loadUrl(origin + "/mobile");
        });
        if (getString(R.string.origin).isEmpty()) {
            retry.setText("点击重试，长按更换服务器");
            retry.setOnLongClickListener(v -> { chooseServer(); return true; });
        }
        root.addView(retry, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));
        setContentView(root);

        WebSettings settings = web.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri url = req.getUrl();
                if (url.toString().startsWith(origin + "/")) return false;
                if (req.isForMainFrame() && req.hasGesture()
                        && ("https".equals(url.getScheme()) || "http".equals(url.getScheme()))) {
                    launch(new Intent(Intent.ACTION_VIEW, url), 0);
                }
                return true;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest req,
                                                  WebResourceError error) {
                if (req.isForMainFrame()) offline();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest req,
                                                      WebResourceResponse resp) {
                if (req.isForMainFrame() && resp.getStatusCode() >= 500) offline();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (!(origin + "/manage").equals(view.getUrl()) || pending != null) return false;
                pending = callback;
                if (!launch(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*"), IMPORT)) {
                    pending = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }
        });
        web.setDownloadListener((url, agent, disposition, type, size) -> {
            if (url.equals(origin + "/subscriptions/export")) {
                launch(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/xml").putExtra(Intent.EXTRA_TITLE, "folo-free.opml"), EXPORT);
            }
        });
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }
        if (state == null || !origin.equals(state.getString("readerOrigin"))
                || web.restoreState(state) == null) web.loadUrl(origin + "/mobile");
    }

    private void chooseServer() {
        EditText field = new EditText(this);
        field.setSingleLine();
        field.setInputType(android.text.InputType.TYPE_CLASS_TEXT
                | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        field.setHint("https://reader.example.com");
        field.setText(origin);
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("连接到自托管阅读器")
                .setMessage("请输入你信任的 HTTPS 站点地址")
                .setView(field)
                .setPositiveButton("连接", null)
                .setNegativeButton("取消", (d, which) -> { if (web == null) finish(); })
                .setOnCancelListener(d -> { if (web == null) finish(); })
                .show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String address = field.getText().toString().trim().replaceFirst("/$", "");
            if (!address.matches("https://[a-zA-Z0-9.-]+")
                    || java.net.URI.create(address).getHost() == null) {
                field.setError("请输入有效的 HTTPS 根地址");
                return;
            }
            getPreferences(MODE_PRIVATE).edit().putString("origin", address).apply();
            dialog.dismiss();
            recreate();
        });
    }

    private boolean launch(Intent intent, int request) {
        try {
            if (request == 0) startActivity(intent);
            else startActivityForResult(intent, request);
            return true;
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "找不到可用的应用", Toast.LENGTH_SHORT).show();
            return false;
        }
    }

    private void offline() {
        web.setVisibility(View.INVISIBLE);
        retry.setVisibility(View.VISIBLE);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri file = result == RESULT_OK && data != null ? data.getData() : null;
        if (file != null && !"content".equals(file.getScheme())) file = null;
        if (request == IMPORT && pending != null) {
            pending.onReceiveValue(file == null ? null : new Uri[]{file});
            pending = null;
        } else if (request == EXPORT && file != null) {
            Uri target = file;
            String cookie = CookieManager.getInstance().getCookie(origin + "/");
            if (cookie != null) new Thread(() -> exportSubscriptions(target, cookie)).start();
        }
    }

    private void exportSubscriptions(Uri target, String cookie) {
        HttpsURLConnection conn = null;
        try {
            conn = (HttpsURLConnection) new URL(origin + "/subscriptions/export").openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Cookie", cookie);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(15000);
            if (conn.getResponseCode() != 200 || conn.getContentType() == null
                    || !conn.getContentType().startsWith("application/xml")) throw new IOException();
            try (InputStream input = conn.getInputStream();
                 OutputStream output = getContentResolver().openOutputStream(target, "wt")) {
                if (output == null) throw new IOException();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = input.read(chunk)) != -1) output.write(chunk, 0, n);
            }
            notifyResult("订阅已导出");
        } catch (IOException | SecurityException e) {
            notifyResult("导出失败，请检查登录状态和网络");
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void notifyResult(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_SHORT).show());
    }

    private void navigateBack() {
        if (web != null && web.canGoBack() && web.isShown()) web.goBack();
        else finish();
    }

    @Override public void onBackPressed() { navigateBack(); }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) {
            out.putString("readerOrigin", origin);
            web.saveState(out);
        }
    }

    @Override protected void onPause() {
        CookieManager.getInstance().flush();
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override protected void onDestroy() {
        if (pending != null) pending.onReceiveValue(null);
        if (web != null) {
            ((FrameLayout) web.getParent()).removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
