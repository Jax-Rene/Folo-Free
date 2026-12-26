package dev.jaxrene.folofree;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.Icon;
import android.graphics.drawable.InsetDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputType;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.util.Collections;
import javax.net.ssl.HttpsURLConnection;

public final class ReaderActivity extends Activity {
    private static final int IMPORT = 1, EXPORT = 2;
    private static final String PREF_ORIGIN = "origin";
    private static final String PREF_PENDING_RESET = "pendingWebReset";
    private static final String PREF_PENDING_CACHE_CLEAR = "pendingWebCacheClear";
    private static final String ACTION_SWITCH_SERVER = "dev.jaxrene.folofree.ACTION_SWITCH_SERVER";
    private static final String SHORTCUT_SWITCH_SERVER = "switch_server";
    private static final String STATE_ORIGIN = "readerOrigin";
    private static final String STATE_OFFLINE = "offlineVisible";
    private static final String STATE_ERROR_TITLE = "errorTitle";
    private static final String STATE_ERROR_DETAIL = "errorDetail";
    private static final String STATE_SETUP_VISIBLE = "setupVisible";
    private static final String STATE_SETUP_BOUND = "setupBound";
    private static final String STATE_SETUP_RETURN_OFFLINE = "setupReturnOffline";
    private static final String STATE_SETUP_INPUT = "setupInput";
    private static final String STATE_SETUP_ERROR = "setupError";
    private static final String STATE_STARTUP_VERIFIED = "startupVerified";
    private static final String[] SETUP_HINTS = {
            "https://reader.example.com", "https://example.org", "https://…"
    };

    // Light palette matching selfhost/public/app.css login artwork.
    private static final int COLOR_LIGHT_SETUP_BG = 0xFFFAF6F2;
    private static final int COLOR_LIGHT_PAPER = 0xFFFFFFFF;
    private static final int COLOR_LIGHT_INK = 0xFF202126;
    private static final int COLOR_LIGHT_SUB = 0xFF666770;
    private static final int COLOR_LIGHT_HINT = 0xFF6E6F78;
    private static final int COLOR_LIGHT_LINE = 0xFFE6E2DD;
    private static final int COLOR_LIGHT_FIELD_LINE = 0xFFD5D1CC;
    private static final int COLOR_LIGHT_PRIMARY = 0xFFBE3E0E;
    private static final int COLOR_LIGHT_ERROR = 0xFFC62828;

    // Dark palette matching selfhost/public/app.css dark media query.
    private static final int COLOR_DARK_BG = 0xFF151517;
    private static final int COLOR_DARK_PAPER = 0xFF1E1E21;
    private static final int COLOR_DARK_INK = 0xFFF1F1F4;
    private static final int COLOR_DARK_SUB = 0xFFACADB7;
    private static final int COLOR_DARK_HINT = 0xFF8E8F9C;
    private static final int COLOR_DARK_LINE = 0xFF35353B;
    private static final int COLOR_DARK_FIELD_LINE = 0xFF42424A;
    private static final int COLOR_DARK_PRIMARY = 0xFFBE3E0E;
    private static final int COLOR_DARK_ACCENT_TEXT = 0xFFFF8C52;
    private static final int COLOR_DARK_ERROR = 0xFFFF8A80;

    private FrameLayout root;
    private LinearLayout webContainer;
    private WebView web;
    private String origin;
    private boolean publicMode;
    private boolean nightMode;
    private ScrollView offlineView;
    private TextView offlineTitle;
    private TextView offlineDetail;
    private TextView offlineHostHint;
    private String errorTitleText = "暂时无法连接阅读器";
    private String errorDetailText = "";
    private LinearLayout loginSwitchBar;
    private ScrollView setupView;
    private TextView setupTitle;
    private EditText setupField;
    private TextView setupError;
    private Button setupSubmitButton;
    private Button setupCancelButton;
    private Button setupClearButton;
    private LinearLayout setupSecondaryGroup;
    private boolean setupBoundMode;
    private boolean setupReturnToOffline;
    private boolean setupProbing;
    private boolean setupCommitLocked;
    private int setupProbeSeq;
    private int startupProbeSeq;
    private boolean startupVerified;
    private boolean hasCommittedPage;
    private boolean resetInFlight;
    private int resetSeq;
    private boolean clearCacheOnNextAttach;
    private Runnable pendingAfterReset;
    private final Runnable updateSetupHint = this::updateSetupFieldHint;
    private ValueCallback<Uri[]> pending;

    @Override protected void onCreate(Bundle state) {
        nightMode = isNightMode(getResources().getConfiguration());
        setTheme(nightMode ? R.style.ReaderThemeDark : R.style.ReaderTheme);
        super.onCreate(state);

        String preset = getString(R.string.origin);
        publicMode = preset.isEmpty();
        if (publicMode) {
            String saved = getPreferences(MODE_PRIVATE).getString(PREF_ORIGIN, "");
            origin = ServerOrigin.normalize(saved);
            if (origin == null) origin = "";
        } else {
            origin = ServerOrigin.normalize(preset);
            if (origin == null) {
                finish();
                return;
            }
        }

        syncServerSwitchShortcut();

        root = new FrameLayout(this);
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        webContainer = new LinearLayout(this);
        webContainer.setOrientation(LinearLayout.VERTICAL);
        if (publicMode) {
            loginSwitchBar = buildLoginSwitchBar();
            webContainer.addView(loginSwitchBar, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT));
        }
        root.addView(webContainer, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        offlineView = buildOfflineView();
        root.addView(offlineView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        if (publicMode) {
            setupView = buildSetupView();
            root.addView(setupView, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT));
        }

        setContentView(root);

        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::navigateBack);
        }

        boolean pendingReset = isPendingReset();
        boolean launchSwitch = publicMode && isSwitchIntent(getIntent());
        if (launchSwitch) {
            getIntent().setAction(Intent.ACTION_MAIN);
        }

        if (origin.isEmpty()) {
            showSetup(false, false);
            restoreSetupDraft(state);
            if (pendingReset) {
                startWebDataReset(null);
            }
        } else if (pendingReset) {
            // Finish an interrupted clear/switch wipe before attaching any WebView.
            applySurfaceColors(false);
            final boolean openSwitchAfterReset = launchSwitch;
            startWebDataReset(() -> {
                if (origin.isEmpty()) return;
                if (openSwitchAfterReset) {
                    showSetup(true, false);
                } else {
                    attachWebView(null, true);
                    runStartupCompatibilityProbe();
                }
            });
        } else {
            startupVerified = state != null && state.getBoolean(STATE_STARTUP_VERIFIED);
            boolean restoreOffline = state != null && state.getBoolean(STATE_OFFLINE);
            attachWebView(state, !restoreOffline);
            if (restoreOffline) {
                showError(state.getString(STATE_ERROR_TITLE), state.getString(STATE_ERROR_DETAIL));
            }
            if (launchSwitch) {
                showSetup(true, restoreOffline);
            } else if (publicMode && state != null && state.getBoolean(STATE_SETUP_VISIBLE)) {
                boolean bound = state.getBoolean(STATE_SETUP_BOUND, true);
                boolean returnOffline = state.getBoolean(STATE_SETUP_RETURN_OFFLINE, restoreOffline);
                showSetup(bound, returnOffline);
                restoreSetupDraft(state);
            } else {
                applySurfaceColors(false);
            }
            if (publicMode && !startupVerified && !restoreOffline) {
                runStartupCompatibilityProbe();
            }
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (publicMode && isSwitchIntent(intent)) {
            intent.setAction(Intent.ACTION_MAIN);
            if (!setupCommitLocked && !resetInFlight && !isPendingReset()) {
                if (origin.isEmpty()) {
                    showSetup(false, false);
                } else {
                    showSetup(true, isOfflineVisible());
                }
            }
        }
    }

    @Override public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (isNightMode(newConfig) != nightMode) {
            // Recreate so Activity theme isLightTheme updates WebView prefers-color-scheme.
            recreate();
        }
    }

    private void attachWebView(Bundle state, boolean autoLoad) {
        if (resetInFlight || isPendingReset() || origin == null || origin.isEmpty()) {
            return;
        }
        destroyWeb(!resetInFlight && !isPendingReset());
        hasCommittedPage = false;
        if (offlineHostHint != null) offlineHostHint.setText(origin);
        if (offlineView != null) offlineView.setVisibility(View.GONE);

        WebView view = new WebView(this);
        view.setBackgroundColor(nightMode ? COLOR_DARK_BG : COLOR_LIGHT_PAPER);
        if (isSetupVisible() || !autoLoad) view.setVisibility(View.INVISIBLE);
        webContainer.addView(view, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        web = view;

        boolean clearedCache = clearCacheOnNextAttach || isPendingCacheClear();
        if (clearedCache) {
            view.clearCache(true);
            view.clearHistory();
            view.clearFormData();
            clearCacheOnNextAttach = false;
            getPreferences(MODE_PRIVATE).edit().remove(PREF_PENDING_CACHE_CLEAR).commit();
        }

        WebSettings settings = view.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        if (Build.VERSION.SDK_INT >= 33) {
            settings.setAlgorithmicDarkeningAllowed(nightMode);
        } else if (Build.VERSION.SDK_INT >= 29) {
            settings.setForceDark(nightMode ? WebSettings.FORCE_DARK_ON : WebSettings.FORCE_DARK_OFF);
        }

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(view, false);

        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView wv, WebResourceRequest req) {
                if (wv != web) return true;
                Uri url = req.getUrl();
                if (url == null) return true;
                if (ServerOrigin.isSameOrigin(origin, url.toString())) return false;
                String scheme = url.getScheme();
                if (req.isForMainFrame()) {
                    if (req.hasGesture()
                            && ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))) {
                        launch(new Intent(Intent.ACTION_VIEW, url), 0);
                    } else if (req.isRedirect() || !hasCommittedPage) {
                        // Server redirected the main frame off the pinned origin.
                        showError("服务器跳转到了其他地址",
                                publicMode ? "当前地址可能未正确配置为 Folo Free 服务，请检查或更换服务器"
                                        : "请检查服务器地址和反向代理配置");
                    }
                }
                return true;
            }
            @Override public void onPageStarted(WebView wv, String url, Bitmap favicon) {
                if (wv == web) updateLoginSwitchButton(url);
            }
            @Override public void onPageCommitVisible(WebView wv, String url) {
                if (wv == web) {
                    hasCommittedPage = true;
                    flushCookiesIfSameOrigin(url);
                    updateLoginSwitchButton(url);
                }
            }
            @Override public void onPageFinished(WebView wv, String url) {
                if (wv == web) {
                    flushCookiesIfSameOrigin(url);
                    updateLoginSwitchButton(url);
                }
            }
            @Override public void doUpdateVisitedHistory(WebView wv, String url, boolean isReload) {
                if (wv == web) {
                    flushCookiesIfSameOrigin(url);
                    updateLoginSwitchButton(url);
                }
            }
            @Override public void onReceivedError(WebView wv, WebResourceRequest req,
                                                  WebResourceError error) {
                if (wv == web && req.isForMainFrame()) {
                    showError("暂时无法连接阅读器", null);
                }
            }
            @Override public void onReceivedHttpError(WebView wv, WebResourceRequest req,
                                                      WebResourceResponse resp) {
                if (wv != web || !req.isForMainFrame()) return;
                int status = resp.getStatusCode();
                if (status == 429) {
                    showError("请求过于频繁", "请稍后重新连接，无需更换服务器（HTTP 429）");
                } else if (ServerOrigin.isTransientHttpError(status)) {
                    showError("服务器暂时异常（HTTP " + status + "）", "请稍后重新连接，或检查服务端状态");
                } else if (status >= 400) {
                    showError("页面无法访问（HTTP " + status + "）",
                            publicMode ? "当前服务器可能不是兼容的 Folo Free 服务，或路径配置有误"
                                    : "请检查服务端路径或反向代理配置");
                }
            }
            @Override public void onReceivedSslError(WebView wv, SslErrorHandler handler,
                                                     SslError error) {
                handler.cancel();
                if (wv == web && error != null && ServerOrigin.isSameOrigin(origin, error.getUrl())) {
                    showError("HTTPS 证书校验失败", "请检查服务器的 HTTPS 证书配置");
                }
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView wv, ValueCallback<Uri[]> callback,
                                                       FileChooserParams params) {
                if (!ServerOrigin.isExactEndpoint(origin, wv.getUrl(), "/manage")
                        || pending != null) {
                    return false;
                }
                pending = callback;
                if (!launch(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*"), IMPORT)) {
                    pending = null;
                    callback.onReceiveValue(null);
                }
                return true;
            }
        });
        view.setDownloadListener((url, agent, disposition, type, size) -> {
            if (ServerOrigin.isExactEndpoint(origin, url, "/subscriptions/export")) {
                launch(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/xml").putExtra(Intent.EXTRA_TITLE, "folo-free.opml"), EXPORT);
            }
        });

        if (!autoLoad) {
            return;
        }
        if (clearedCache || state == null || !origin.equals(state.getString(STATE_ORIGIN))
                || view.restoreState(state) == null) {
            view.loadUrl(origin + "/mobile");
        } else {
            hasCommittedPage = true;
            updateLoginSwitchButton(view.getUrl());
        }
    }

    private ScrollView buildSetupView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        scroll.setVisibility(View.GONE);

        LinearLayout center = new LinearLayout(this);
        center.setOrientation(LinearLayout.VERTICAL);
        center.setGravity(Gravity.CENTER);
        center.setPadding(dp(16), dp(24), dp(16), dp(24));
        scroll.addView(center, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT));

        MaxWidthLinearLayout card = new MaxWidthLinearLayout(this, dp(400));
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(22), dp(26), dp(22), dp(26));
        card.setBackground(roundedCardBackground());
        if (!nightMode) card.setElevation(dp(2));
        center.addView(card, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        LinearLayout brandRow = new LinearLayout(this);
        brandRow.setOrientation(LinearLayout.HORIZONTAL);
        brandRow.setGravity(Gravity.CENTER_VERTICAL);
        card.addView(brandRow, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.reader);
        icon.setScaleType(ImageView.ScaleType.CENTER_CROP);
        icon.setContentDescription(null);
        final int iconRadius = dp(8);
        icon.setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), iconRadius);
            }
        });
        icon.setClipToOutline(true);
        brandRow.addView(icon, new LinearLayout.LayoutParams(dp(34), dp(34)));

        TextView wordmark = new TextView(this);
        wordmark.setText("Folo Free");
        wordmark.setTypeface(Typeface.DEFAULT_BOLD);
        wordmark.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        wordmark.setLetterSpacing(-0.03f);
        wordmark.setTextColor(inkColor());
        LinearLayout.LayoutParams wordmarkParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        wordmarkParams.leftMargin = dp(10);
        brandRow.addView(wordmark, wordmarkParams);

        setupTitle = new TextView(this);
        setupTitle.setText("连接到阅读器");
        setupTitle.setTypeface(Typeface.DEFAULT_BOLD);
        setupTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        setupTitle.setLetterSpacing(-0.02f);
        setupTitle.setTextColor(inkColor());
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        titleParams.topMargin = dp(24);
        card.addView(setupTitle, titleParams);

        TextView subtitle = new TextView(this);
        subtitle.setText("输入自托管阅读器的 HTTPS 地址");
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        subtitle.setLineSpacing(0f, 1.35f);
        subtitle.setTextColor(subColor());
        LinearLayout.LayoutParams subtitleParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        subtitleParams.topMargin = dp(6);
        card.addView(subtitle, subtitleParams);

        setupField = new EditText(this);
        setupField.setId(View.generateViewId());
        // Keep manual draft/error restoration; View state restore would fire TextWatcher and clear setupError.
        setupField.setSaveEnabled(false);
        subtitle.setLabelFor(setupField.getId());
        setupField.setSingleLine(true);
        setupField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        setupField.setImeOptions(EditorInfo.IME_ACTION_DONE);
        setupField.setHint(SETUP_HINTS[0]);
        setupField.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        setupField.setTextColor(inkColor());
        setupField.setHintTextColor(nightMode ? COLOR_DARK_HINT : COLOR_LIGHT_HINT);
        setupField.setGravity(Gravity.CENTER_VERTICAL);
        setupField.setMinHeight(dp(50));
        setupField.setMinimumHeight(dp(50));
        setupField.setPadding(dp(14), dp(12), dp(14), dp(12));
        setupField.setBackground(outlinedFieldBackground());
        LinearLayout.LayoutParams fieldParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        fieldParams.topMargin = dp(20);
        card.addView(setupField, fieldParams);

        setupError = new TextView(this);
        setupError.setTextColor(nightMode ? COLOR_DARK_ERROR : COLOR_LIGHT_ERROR);
        setupError.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        setupError.setLineSpacing(0f, 1.3f);
        setupError.setVisibility(View.GONE);
        LinearLayout.LayoutParams errorParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        errorParams.topMargin = dp(8);
        card.addView(setupError, errorParams);

        setupSubmitButton = new Button(this);
        styleButton(setupSubmitButton, "连接阅读器", primaryButtonBackground(), Color.WHITE,
                15, Typeface.DEFAULT_BOLD, 50, 16, 12);
        setupSubmitButton.setOnClickListener(v -> submitSetup());
        LinearLayout.LayoutParams submitParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        submitParams.topMargin = dp(18);
        card.addView(setupSubmitButton, submitParams);

        setupSecondaryGroup = new LinearLayout(this);
        setupSecondaryGroup.setOrientation(LinearLayout.VERTICAL);
        setupSecondaryGroup.setVisibility(View.GONE);
        LinearLayout.LayoutParams secondaryGroupParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        secondaryGroupParams.topMargin = dp(10);
        card.addView(setupSecondaryGroup, secondaryGroupParams);

        setupCancelButton = new Button(this);
        styleButton(setupCancelButton, "取消", secondaryButtonBackground(), inkColor(),
                14, Typeface.create("sans-serif-medium", Typeface.NORMAL), 46, 16, 10);
        setupCancelButton.setOnClickListener(v -> cancelSetup());
        setupSecondaryGroup.addView(setupCancelButton, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        setupClearButton = new Button(this);
        styleButton(setupClearButton, "清除当前地址", textButtonBackground(), subColor(),
                13, Typeface.DEFAULT, 44, 12, 10);
        setupClearButton.setOnClickListener(v -> clearBoundServer());
        LinearLayout.LayoutParams clearParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        clearParams.topMargin = dp(6);
        setupSecondaryGroup.addView(setupClearButton, clearParams);

        setupField.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable s) {
                clearSetupError();
            }
        });
        setupField.setOnEditorActionListener((v, actionId, event) -> {
            boolean done = actionId == EditorInfo.IME_ACTION_DONE
                    || (actionId == EditorInfo.IME_NULL && event != null
                    && event.getAction() == KeyEvent.ACTION_DOWN);
            if (done) {
                submitSetup();
                return true;
            }
            return false;
        });
        setupField.addOnLayoutChangeListener((v, l, t, r, b, oldL, oldT, oldR, oldB) -> {
            if (r - l != oldR - oldL && v == setupField) {
                // Defer setHint until after the layout pass without capturing the View.
                v.removeCallbacks(updateSetupHint);
                v.post(updateSetupHint);
            }
        });

        return scroll;
    }

    private void updateSetupFieldHint() {
        if (setupField == null || isFinishing() || isDestroyed()
                || !isSetupVisible() || !setupField.isAttachedToWindow()) {
            return;
        }
        int available = setupField.getWidth() - setupField.getCompoundPaddingLeft()
                - setupField.getCompoundPaddingRight();
        if (available <= 0) return;
        // Pick the longest example URL that fits without clipping at large font scales.
        String hint = SETUP_HINTS[SETUP_HINTS.length - 1];
        for (String candidate : SETUP_HINTS) {
            if (setupField.getPaint().measureText(candidate) <= available) {
                hint = candidate;
                break;
            }
        }
        if (!TextUtils.equals(setupField.getHint(), hint)) setupField.setHint(hint);
    }

    private LinearLayout buildLoginSwitchBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.END | Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(nightMode ? COLOR_DARK_BG : COLOR_LIGHT_SETUP_BG);
        bar.setPadding(dp(14), dp(6), dp(14), dp(2));
        bar.setVisibility(View.GONE);
        bar.addView(buildLoginSwitchButton(), new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));
        return bar;
    }

    private Button buildLoginSwitchButton() {
        Button button = new Button(this);
        styleButton(button, "更换服务器", pillButtonBackground(), subColor(),
                13, Typeface.create("sans-serif-medium", Typeface.NORMAL), 48, 14, 10);
        button.setMinWidth(dp(48));
        button.setMinimumWidth(dp(48));
        button.setMaxLines(2);
        button.setEllipsize(TextUtils.TruncateAt.END);
        button.setOnClickListener(v -> showSetup(true, false));
        return button;
    }

    private ScrollView buildOfflineView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        scroll.setVisibility(View.GONE);

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setPadding(dp(24), dp(24), dp(24), dp(24));
        scroll.addView(panel, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT));

        offlineTitle = new TextView(this);
        offlineTitle.setText(errorTitleText);
        offlineTitle.setTypeface(Typeface.DEFAULT_BOLD);
        offlineTitle.setTextColor(inkColor());
        offlineTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        offlineTitle.setGravity(Gravity.CENTER_HORIZONTAL);
        panel.addView(offlineTitle);

        offlineDetail = new TextView(this);
        offlineDetail.setTextColor(subColor());
        offlineDetail.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        offlineDetail.setLineSpacing(0f, 1.35f);
        offlineDetail.setGravity(Gravity.CENTER_HORIZONTAL);
        offlineDetail.setMaxWidth(dp(320));
        offlineDetail.setVisibility(View.GONE);
        LinearLayout.LayoutParams detailParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        detailParams.topMargin = dp(8);
        panel.addView(offlineDetail, detailParams);

        if (publicMode) {
            offlineHostHint = new TextView(this);
            offlineHostHint.setText(origin);
            offlineHostHint.setTextColor(subColor());
            offlineHostHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            offlineHostHint.setGravity(Gravity.CENTER_HORIZONTAL);
            LinearLayout.LayoutParams hintParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            hintParams.topMargin = dp(6);
            panel.addView(offlineHostHint, hintParams);
        }

        Button retryButton = new Button(this);
        styleButton(retryButton, "重新连接", primaryButtonBackground(), Color.WHITE,
                14, Typeface.DEFAULT_BOLD, 46, 28, 10);
        retryButton.setOnClickListener(v -> retryLoad());
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        retryParams.topMargin = dp(20);
        panel.addView(retryButton, retryParams);

        if (publicMode) {
            // Explicit change-server action for public builds only; preset builds remain pinned.
            Button switchServer = new Button(this);
            styleButton(switchServer, "更换服务器", textButtonBackground(), accentTextColor(),
                    14, Typeface.DEFAULT, 44, 18, 10);
            switchServer.setOnClickListener(v -> showSetup(true, true));
            LinearLayout.LayoutParams switchParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            switchParams.topMargin = dp(8);
            panel.addView(switchServer, switchParams);
        }

        return scroll;
    }

    private void showSetup(boolean bound, boolean returnToOffline) {
        if (!publicMode || setupView == null) return;
        setupProbeSeq++;
        setSetupBusy(false, false);
        setupBoundMode = bound;
        setupReturnToOffline = bound && returnToOffline;
        setupTitle.setText(bound ? "更换阅读器地址" : "连接到阅读器");
        setupSecondaryGroup.setVisibility(bound ? View.VISIBLE : View.GONE);
        clearSetupError();
        setupField.setText(bound ? origin : "");
        setupField.setSelection(setupField.getText().length());
        if (offlineView != null) offlineView.setVisibility(View.GONE);
        if (web != null) web.setVisibility(View.INVISIBLE);
        updateLoginSwitchButton(null);
        setupView.setVisibility(View.VISIBLE);
        setupView.scrollTo(0, 0);
        applySurfaceColors(true);
    }

    private void restoreSetupDraft(Bundle state) {
        if (state == null || setupField == null) return;
        String input = state.getString(STATE_SETUP_INPUT);
        if (input != null) {
            setupField.setText(input);
            setupField.setSelection(setupField.getText().length());
        }
        String err = state.getString(STATE_SETUP_ERROR);
        if (err != null && !err.isEmpty()) {
            showSetupError(err);
        }
    }

    private void submitSetup() {
        if (!publicMode || setupField == null || setupProbing || setupCommitLocked) return;
        ServerOrigin.ParseResult parsed = ServerOrigin.parse(setupField.getText().toString());
        if (!parsed.isValid()) {
            showSetupError(originErrorMessage(parsed.error));
            return;
        }
        hideKeyboard();
        clearSetupError();

        final String candidate = parsed.origin;
        final int seq = ++setupProbeSeq;
        setSetupBusy(true, false);

        new Thread(() -> {
            ServerOrigin.ProbeResult result = ServerOrigin.probeLogin(candidate);
            runOnUiThread(() -> onSetupProbeFinished(seq, candidate, result));
        }, "folo-login-probe").start();
    }

    private void onSetupProbeFinished(int seq, String candidate, ServerOrigin.ProbeResult result) {
        if (seq != setupProbeSeq || isFinishing() || isDestroyed()) return;
        if (!result.isOk()) {
            setSetupBusy(false, false);
            showSetupError(probeErrorMessage(result));
            return;
        }

        // Same-origin retry while still bound: keep existing session, storage, and cache.
        if (web != null && candidate.equals(origin)
                && !resetInFlight && !isPendingReset() && !isPendingCacheClear()) {
            setSetupBusy(false, false);
            setupBoundMode = false;
            setupReturnToOffline = false;
            startupVerified = true;
            setupView.setVisibility(View.GONE);
            applySurfaceColors(false);
            retryLoad();
            return;
        }

        // New origin or post-unbind bind: lock setup until prior browsing data is wiped.
        setSetupBusy(true, true);
        startupProbeSeq++;
        startupVerified = true;

        boolean needsReset = !origin.isEmpty() || resetInFlight || isPendingReset();
        origin = candidate;

        if (needsReset) {
            getPreferences(MODE_PRIVATE).edit()
                    .putString(PREF_ORIGIN, origin)
                    .putBoolean(PREF_PENDING_RESET, true)
                    .putBoolean(PREF_PENDING_CACHE_CLEAR, true)
                    .commit();
            Runnable finishSwitch = () -> finishActivatedOrigin(candidate);
            if (resetInFlight) {
                pendingAfterReset = finishSwitch;
            } else {
                startWebDataReset(finishSwitch);
            }
        } else {
            getPreferences(MODE_PRIVATE).edit().putString(PREF_ORIGIN, origin).commit();
            finishActivatedOrigin(candidate);
        }
    }

    private void finishActivatedOrigin(String expectedOrigin) {
        if (!expectedOrigin.equals(origin) || isFinishing() || isDestroyed()) return;
        setSetupBusy(false, false);
        setupBoundMode = false;
        setupReturnToOffline = false;
        if (setupView != null) setupView.setVisibility(View.GONE);
        applySurfaceColors(false);
        attachWebView(null, true);
    }

    private void cancelSetup() {
        if (!setupBoundMode || setupView == null || setupCommitLocked) return;
        setupProbeSeq++;
        setSetupBusy(false, false);
        hideKeyboard();
        boolean returnOffline = setupReturnToOffline;
        setupBoundMode = false;
        setupReturnToOffline = false;
        setupView.setVisibility(View.GONE);
        applySurfaceColors(false);
        if (returnOffline) {
            if (offlineView != null) offlineView.setVisibility(View.VISIBLE);
        } else if (web == null) {
            if (!origin.isEmpty() && !resetInFlight && !isPendingReset()) {
                attachWebView(null, true);
                if (publicMode && !startupVerified) {
                    runStartupCompatibilityProbe();
                }
            } else if (offlineView != null) {
                offlineView.setVisibility(View.VISIBLE);
            }
        } else {
            web.setVisibility(View.VISIBLE);
            updateLoginSwitchButton(web.getUrl());
        }
    }

    private void clearBoundServer() {
        if (!publicMode || setupProbing || setupCommitLocked) return;
        setupProbeSeq++;
        startupProbeSeq++;
        startupVerified = false;
        hideKeyboard();
        getPreferences(MODE_PRIVATE).edit()
                .remove(PREF_ORIGIN)
                .putBoolean(PREF_PENDING_RESET, true)
                .putBoolean(PREF_PENDING_CACHE_CLEAR, true)
                .commit();
        origin = "";
        showSetup(false, false);
        startWebDataReset(null);
    }

    private void startWebDataReset(Runnable onComplete) {
        final int seq = ++resetSeq;
        resetInFlight = true;
        clearCacheOnNextAttach = true;
        pendingAfterReset = onComplete;

        getPreferences(MODE_PRIVATE).edit()
                .putBoolean(PREF_PENDING_RESET, true)
                .putBoolean(PREF_PENDING_CACHE_CLEAR, true)
                .commit();
        destroyWeb(false);

        WebStorage.getInstance().deleteAllData();
        CookieManager cookies = CookieManager.getInstance();
        cookies.removeSessionCookies(null);
        cookies.removeAllCookies(removed -> {
            // Persist the empty cookie store so a later relaunch cannot revive old sessions.
            cookies.flush();
            WebStorage.getInstance().deleteAllData();
            if (seq != resetSeq || isFinishing() || isDestroyed()) {
                return;
            }
            getPreferences(MODE_PRIVATE).edit().remove(PREF_PENDING_RESET).commit();
            resetInFlight = false;
            Runnable next = pendingAfterReset;
            pendingAfterReset = null;
            if (next != null) {
                next.run();
            }
        });
    }

    private void runStartupCompatibilityProbe() {
        if (!publicMode || origin == null || origin.isEmpty() || resetInFlight || isPendingReset()) {
            return;
        }
        final String expectedOrigin = origin;
        final int seq = ++startupProbeSeq;
        new Thread(() -> {
            ServerOrigin.ProbeResult result = ServerOrigin.probeLogin(expectedOrigin);
            runOnUiThread(() -> {
                if (seq != startupProbeSeq || isFinishing() || isDestroyed()) return;
                if (!expectedOrigin.equals(origin) || resetInFlight) return;
                if (result.isOk()) {
                    startupVerified = true;
                } else if (result.isDefinitivelyIncompatible()) {
                    showError(incompatibleOverlayTitle(result), incompatibleOverlayDetail(result));
                }
            });
        }, "folo-origin-check").start();
    }

    private void setSetupBusy(boolean probing, boolean commitLocked) {
        setupProbing = probing;
        setupCommitLocked = commitLocked;
        if (setupField != null) {
            setupField.setEnabled(!probing);
            setupField.setAlpha(probing ? 0.65f : 1f);
        }
        if (setupSubmitButton != null) {
            setupSubmitButton.setEnabled(!probing);
            setupSubmitButton.setAlpha(probing ? 0.72f : 1f);
            setupSubmitButton.setText(probing
                    ? (commitLocked ? "正在切换服务器…" : "正在验证服务器…")
                    : "连接阅读器");
        }
        if (setupCancelButton != null) {
            setupCancelButton.setEnabled(!commitLocked);
            setupCancelButton.setAlpha(commitLocked ? 0.55f : 1f);
        }
        if (setupClearButton != null) {
            setupClearButton.setEnabled(!probing);
            setupClearButton.setAlpha(probing ? 0.55f : 1f);
        }
    }

    private void showSetupError(String message) {
        if (setupError != null) {
            setupError.setText(message);
            setupError.setVisibility(View.VISIBLE);
        }
    }

    private void clearSetupError() {
        if (setupError != null && setupError.getVisibility() == View.VISIBLE) {
            setupError.setText("");
            setupError.setVisibility(View.GONE);
        }
    }

    private void retryLoad() {
        if (resetInFlight || isPendingReset() || origin == null || origin.isEmpty()) return;
        if (offlineView != null) offlineView.setVisibility(View.GONE);
        hasCommittedPage = false;
        if (web == null) {
            attachWebView(null, true);
        } else {
            web.setVisibility(View.VISIBLE);
            web.loadUrl(origin + "/mobile");
        }
        if (publicMode && !startupVerified) {
            runStartupCompatibilityProbe();
        }
    }

    private void flushCookiesIfSameOrigin(String url) {
        if (!resetInFlight && !isPendingReset()
                && origin != null && !origin.isEmpty()
                && ServerOrigin.isSameOrigin(origin, url)) {
            CookieManager.getInstance().flush();
        }
    }

    private void updateLoginSwitchButton(String url) {
        if (!publicMode || loginSwitchBar == null) return;
        boolean show = web != null
                && web.getVisibility() == View.VISIBLE
                && !isOfflineVisible()
                && !isSetupVisible()
                && origin != null && !origin.isEmpty()
                && ServerOrigin.hasPath(origin, url, "/login");
        int nextVisibility = show ? View.VISIBLE : View.GONE;
        if (loginSwitchBar.getVisibility() != nextVisibility) {
            loginSwitchBar.setVisibility(nextVisibility);
            if (!isSetupVisible()) {
                applySurfaceColors(false);
            }
        }
    }

    private boolean isLoginSwitchVisible() {
        return loginSwitchBar != null && loginSwitchBar.getVisibility() == View.VISIBLE;
    }

    private boolean isPendingReset() {
        return getPreferences(MODE_PRIVATE).getBoolean(PREF_PENDING_RESET, false);
    }

    private boolean isPendingCacheClear() {
        return getPreferences(MODE_PRIVATE).getBoolean(PREF_PENDING_CACHE_CLEAR, false);
    }

    private boolean isOfflineVisible() {
        return offlineView != null && offlineView.getVisibility() == View.VISIBLE;
    }

    private boolean isSetupVisible() {
        return setupView != null && setupView.getVisibility() == View.VISIBLE;
    }

    private static boolean isSwitchIntent(Intent intent) {
        return intent != null && ACTION_SWITCH_SERVER.equals(intent.getAction());
    }

    private void syncServerSwitchShortcut() {
        try {
            ShortcutManager sm = getSystemService(ShortcutManager.class);
            if (sm == null) return;
            if (!publicMode) {
                sm.removeDynamicShortcuts(Collections.singletonList(SHORTCUT_SWITCH_SERVER));
                return;
            }
            Intent intent = new Intent(this, ReaderActivity.class)
                    .setAction(ACTION_SWITCH_SERVER)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            ShortcutInfo shortcut = new ShortcutInfo.Builder(this, SHORTCUT_SWITCH_SERVER)
                    .setShortLabel("更换服务器")
                    .setLongLabel("更换阅读器服务器")
                    .setIcon(Icon.createWithResource(this, R.drawable.reader))
                    .setIntent(intent)
                    .build();
            sm.setDynamicShortcuts(Collections.singletonList(shortcut));
        } catch (RuntimeException ignored) {
            // Ignore launcher shortcut failures on restricted profiles or OEM builds.
        }
    }

    private void applySurfaceColors(boolean setupActive) {
        boolean warmBg = setupActive || isLoginSwitchVisible();
        int bg;
        if (nightMode) {
            bg = COLOR_DARK_BG;
        } else {
            bg = warmBg ? COLOR_LIGHT_SETUP_BG : COLOR_LIGHT_PAPER;
        }
        if (root != null) root.setBackgroundColor(bg);
        if (setupView != null && setupActive) setupView.setBackgroundColor(bg);
        if (offlineView != null) offlineView.setBackgroundColor(bg);
        applySystemBars(bg);
    }

    private void applySystemBars(int barColor) {
        getWindow().setStatusBarColor(barColor);
        if (nightMode || Build.VERSION.SDK_INT >= 27) {
            getWindow().setNavigationBarColor(barColor);
        } else {
            // API 26 lacks light navigation bar icons; keep nav bar dark for legibility.
            getWindow().setNavigationBarColor(COLOR_DARK_BG);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(nightMode ? 0 : mask, mask);
            }
        } else {
            View decor = getWindow().getDecorView();
            int flags = decor.getSystemUiVisibility();
            int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 27) {
                lightFlags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            decor.setSystemUiVisibility(nightMode ? (flags & ~lightFlags) : (flags | lightFlags));
        }
    }

    private void styleButton(Button button, String label, Drawable background, int textColor,
                             int textSizeSp, Typeface typeface, int minHeightDp,
                             int padHorizontalDp, int padVerticalDp) {
        button.setAllCaps(false);
        button.setText(label);
        button.setTypeface(typeface);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, textSizeSp);
        button.setTextColor(textColor);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(dp(minHeightDp));
        button.setMinimumHeight(dp(minHeightDp));
        button.setStateListAnimator(null);
        button.setElevation(0f);
        button.setBackground(background);
        button.setPadding(dp(padHorizontalDp), dp(padVerticalDp),
                dp(padHorizontalDp), dp(padVerticalDp));
    }

    private Drawable roundedCardBackground() {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(nightMode ? COLOR_DARK_PAPER : COLOR_LIGHT_PAPER);
        bg.setCornerRadius(dp(16));
        bg.setStroke(dp(1), nightMode ? COLOR_DARK_LINE : COLOR_LIGHT_LINE);
        return bg;
    }

    private Drawable outlinedFieldBackground() {
        GradientDrawable focused = new GradientDrawable();
        focused.setColor(nightMode ? COLOR_DARK_BG : COLOR_LIGHT_PAPER);
        focused.setCornerRadius(dp(10));
        focused.setStroke(dp(2), nightMode ? COLOR_DARK_ACCENT_TEXT : COLOR_LIGHT_PRIMARY);

        GradientDrawable normal = new GradientDrawable();
        normal.setColor(nightMode ? COLOR_DARK_BG : COLOR_LIGHT_PAPER);
        normal.setCornerRadius(dp(10));
        normal.setStroke(dp(1), nightMode ? COLOR_DARK_FIELD_LINE : COLOR_LIGHT_FIELD_LINE);

        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, focused);
        states.addState(new int[]{}, normal);
        return states;
    }

    private Drawable primaryButtonBackground() {
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(nightMode ? COLOR_DARK_PRIMARY : COLOR_LIGHT_PRIMARY);
        fill.setCornerRadius(dp(10));
        return new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), fill, null);
    }

    private Drawable secondaryButtonBackground() {
        GradientDrawable outline = new GradientDrawable();
        outline.setColor(Color.TRANSPARENT);
        outline.setCornerRadius(dp(10));
        outline.setStroke(dp(1), nightMode ? COLOR_DARK_FIELD_LINE : COLOR_LIGHT_FIELD_LINE);
        int ripple = nightMode ? 0x22FFFFFF : 0x16000000;
        return new RippleDrawable(ColorStateList.valueOf(ripple), outline, null);
    }

    private Drawable textButtonBackground() {
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(Color.WHITE);
        mask.setCornerRadius(dp(10));
        int ripple = nightMode ? 0x22FFFFFF : 0x14000000;
        return new RippleDrawable(ColorStateList.valueOf(ripple), null, mask);
    }

    private Drawable pillButtonBackground() {
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(nightMode ? COLOR_DARK_PAPER : COLOR_LIGHT_PAPER);
        fill.setCornerRadius(dp(20));
        fill.setStroke(dp(1), nightMode ? COLOR_DARK_LINE : COLOR_LIGHT_LINE);
        int ripple = nightMode ? 0x22FFFFFF : 0x16000000;
        // Expand touch target to 48dp while keeping a 40dp visual pill inset vertically.
        return new InsetDrawable(
                new RippleDrawable(ColorStateList.valueOf(ripple), fill, null),
                0, dp(4), 0, dp(4));
    }

    private int inkColor() {
        return nightMode ? COLOR_DARK_INK : COLOR_LIGHT_INK;
    }

    private int subColor() {
        return nightMode ? COLOR_DARK_SUB : COLOR_LIGHT_SUB;
    }

    private int accentTextColor() {
        return nightMode ? COLOR_DARK_ACCENT_TEXT : COLOR_LIGHT_PRIMARY;
    }

    private static boolean isNightMode(Configuration config) {
        return (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private void hideKeyboard() {
        InputMethodManager imm = getSystemService(InputMethodManager.class);
        View target = getCurrentFocus();
        if (target == null) target = setupField;
        if (imm != null && target != null) {
            imm.hideSoftInputFromWindow(target.getWindowToken(), 0);
        }
    }

    private String originErrorMessage(ServerOrigin.ErrorCode error) {
        if (error == null) return "请输入有效的 HTTPS 根地址";
        switch (error) {
            case EMPTY:
                return "请输入服务器地址";
            case SCHEME_NOT_HTTPS:
                return "仅支持 https:// 开头的站点地址";
            case CREDENTIALS_NOT_ALLOWED:
                return "地址不能包含用户名或密码";
            case PATH_QUERY_FRAGMENT_NOT_ALLOWED:
                return "请输入站点根地址，不要包含路径、参数或锚点";
            case INVALID_PORT:
                return "端口需为 1–65535 的有效数字";
            case INVALID_HOST:
            default:
                return "请输入有效的主机名或 IPv4 地址";
        }
    }

    private String probeErrorMessage(ServerOrigin.ProbeResult result) {
        if (result == null || result.status == null) {
            return "无法验证服务器，请检查地址和网络后重试";
        }
        switch (result.status) {
            case INCOMPATIBLE_REDIRECT:
                return "服务器发生了跳转（HTTP " + result.httpCode + "），请确认填写的是可直接访问的 Folo Free 根地址";
            case INCOMPATIBLE_HTTP:
                return "该地址不是兼容的 Folo Free 服务（HTTP " + result.httpCode + "）";
            case INCOMPATIBLE_CONTENT:
                return "该地址不是兼容的 Folo Free 服务，请检查地址是否正确";
            case SERVER_ERROR:
                if (result.httpCode == 429) return "请求过于频繁，请稍后重试（HTTP 429）";
                return "服务器暂时异常（HTTP " + result.httpCode + "），请稍后重试";
            case TLS_ERROR:
                return "HTTPS 证书校验失败，请检查服务器证书配置";
            case TIMEOUT:
                return "连接服务器超时，请检查地址和网络后重试";
            case DNS_ERROR:
                return "无法解析该域名，请检查地址和网络连接";
            case NETWORK_ERROR:
            default:
                return "无法连接到服务器，请检查地址和网络后重试";
        }
    }

    private String incompatibleOverlayTitle(ServerOrigin.ProbeResult result) {
        if (result.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_REDIRECT) {
            return "服务器发生了跳转（HTTP " + result.httpCode + "）";
        }
        if (result.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_HTTP) {
            return "页面无法访问（HTTP " + result.httpCode + "）";
        }
        return "当前服务器不兼容";
    }

    private String incompatibleOverlayDetail(ServerOrigin.ProbeResult result) {
        if (result.status == ServerOrigin.ProbeStatus.INCOMPATIBLE_REDIRECT) {
            return "该地址未直接返回 Folo Free 登录页，请检查或更换服务器";
        }
        return "该地址不是兼容的 Folo Free 服务，请检查或更换服务器";
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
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

    private void showError(String title, String detail) {
        errorTitleText = title != null && !title.isEmpty() ? title : "暂时无法连接阅读器";
        errorDetailText = detail != null ? detail : "";
        if (offlineTitle != null) offlineTitle.setText(errorTitleText);
        if (offlineDetail != null) {
            offlineDetail.setText(errorDetailText);
            offlineDetail.setVisibility(errorDetailText.isEmpty() ? View.GONE : View.VISIBLE);
        }
        if (offlineHostHint != null) offlineHostHint.setText(origin);
        if (web != null) web.setVisibility(View.INVISIBLE);
        updateLoginSwitchButton(null);
        if (!isSetupVisible()) {
            if (offlineView != null) offlineView.setVisibility(View.VISIBLE);
        } else if (setupBoundMode) {
            setupReturnToOffline = true;
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri file = result == RESULT_OK && data != null ? data.getData() : null;
        if (file != null && !"content".equals(file.getScheme())) file = null;
        if (request == IMPORT && pending != null) {
            pending.onReceiveValue(file == null ? null : new Uri[]{file});
            pending = null;
        } else if (request == EXPORT && file != null && origin != null && !origin.isEmpty()) {
            Uri target = file;
            String exportOrigin = origin;
            String cookie = CookieManager.getInstance().getCookie(exportOrigin + "/");
            if (cookie != null) new Thread(() -> exportSubscriptions(exportOrigin, target, cookie)).start();
        }
    }

    private void exportSubscriptions(String exportOrigin, Uri target, String cookie) {
        HttpsURLConnection conn = null;
        try {
            conn = (HttpsURLConnection) new URL(exportOrigin + "/subscriptions/export").openConnection();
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
        if (isSetupVisible()) {
            if (setupCommitLocked) return;
            if (setupBoundMode) {
                cancelSetup();
            } else {
                finish();
            }
            return;
        }
        if (web != null && web.canGoBack() && web.isShown()) web.goBack();
        else finish();
    }

    @Override public void onBackPressed() { navigateBack(); }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null && !resetInFlight && !isPendingReset() && !isPendingCacheClear()) {
            out.putString(STATE_ORIGIN, origin);
            web.saveState(out);
        }
        out.putBoolean(STATE_STARTUP_VERIFIED, startupVerified);
        boolean setupShowing = isSetupVisible();
        boolean offlineActive = isOfflineVisible() || (setupShowing && setupBoundMode && setupReturnToOffline);
        if (offlineActive) {
            out.putBoolean(STATE_OFFLINE, true);
            out.putString(STATE_ERROR_TITLE, errorTitleText);
            out.putString(STATE_ERROR_DETAIL, errorDetailText);
        }
        if (setupShowing) {
            out.putBoolean(STATE_SETUP_VISIBLE, true);
            out.putBoolean(STATE_SETUP_BOUND, setupBoundMode);
            out.putBoolean(STATE_SETUP_RETURN_OFFLINE, setupReturnToOffline);
            out.putString(STATE_SETUP_INPUT, setupField.getText().toString());
            if (setupError.getVisibility() == View.VISIBLE) {
                out.putString(STATE_SETUP_ERROR, setupError.getText().toString());
            }
        }
    }

    @Override protected void onPause() {
        if (!resetInFlight && !isPendingReset()) {
            CookieManager.getInstance().flush();
        }
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onStop() {
        if (!resetInFlight && !isPendingReset()) {
            CookieManager.getInstance().flush();
        }
        super.onStop();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    private void destroyWeb(boolean flushCookies) {
        if (web != null) {
            if (flushCookies) {
                CookieManager.getInstance().flush();
            } else {
                web.clearCache(true);
                web.clearHistory();
                web.clearFormData();
            }
            web.stopLoading();
            if (webContainer != null) webContainer.removeView(web);
            web.destroy();
            web = null;
        }
        updateLoginSwitchButton(null);
    }

    @Override protected void onDestroy() {
        setupProbeSeq++;
        startupProbeSeq++;
        resetSeq++;
        pendingAfterReset = null;
        if (setupField != null) setupField.removeCallbacks(updateSetupHint);
        if (pending != null) {
            pending.onReceiveValue(null);
            pending = null;
        }
        destroyWeb(!resetInFlight && !isPendingReset());
        super.onDestroy();
    }

    private static final class MaxWidthLinearLayout extends LinearLayout {
        private final int maxWidthPx;

        MaxWidthLinearLayout(Context context, int maxWidthPx) {
            super(context);
            this.maxWidthPx = maxWidthPx;
        }

        @Override protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int width = MeasureSpec.getSize(widthMeasureSpec);
            if (maxWidthPx > 0 && width > maxWidthPx) {
                widthMeasureSpec = MeasureSpec.makeMeasureSpec(
                        maxWidthPx, MeasureSpec.getMode(widthMeasureSpec));
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec);
        }
    }
}
