package dev.jaxrene.folofree;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputType;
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
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

public final class ReaderActivity extends Activity {
    private static final int IMPORT = 1, EXPORT = 2;
    private static final String STATE_ORIGIN = "readerOrigin";
    private static final String STATE_OFFLINE = "offlineVisible";
    private static final String STATE_SETUP_VISIBLE = "setupVisible";
    private static final String STATE_SETUP_INPUT = "setupInput";
    private static final String STATE_SETUP_ERROR = "setupError";

    // Light palette matching selfhost/public/app.css login artwork.
    private static final int COLOR_LIGHT_SETUP_BG = 0xFFFAF6F2;
    private static final int COLOR_LIGHT_PAPER = 0xFFFFFFFF;
    private static final int COLOR_LIGHT_INK = 0xFF202126;
    private static final int COLOR_LIGHT_SUB = 0xFF666770;
    private static final int COLOR_LIGHT_HINT = 0xFF9A9BA3;
    private static final int COLOR_LIGHT_LINE = 0xFFE6E2DD;
    private static final int COLOR_LIGHT_FIELD_LINE = 0xFFD5D1CC;
    private static final int COLOR_LIGHT_PRIMARY = 0xFFCC4414;
    private static final int COLOR_LIGHT_ERROR = 0xFFC62828;

    // Dark palette matching selfhost/public/app.css dark media query.
    private static final int COLOR_DARK_BG = 0xFF151517;
    private static final int COLOR_DARK_PAPER = 0xFF1E1E21;
    private static final int COLOR_DARK_INK = 0xFFF1F1F4;
    private static final int COLOR_DARK_SUB = 0xFFACADB7;
    private static final int COLOR_DARK_HINT = 0xFF7B7C88;
    private static final int COLOR_DARK_LINE = 0xFF35353B;
    private static final int COLOR_DARK_FIELD_LINE = 0xFF42424A;
    private static final int COLOR_DARK_PRIMARY = 0xFFD94B17;
    private static final int COLOR_DARK_ACCENT_TEXT = 0xFFFF8C52;
    private static final int COLOR_DARK_ERROR = 0xFFFF8A80;

    private FrameLayout root;
    private WebView web;
    private String origin;
    private boolean publicMode;
    private boolean nightMode;
    private ScrollView offlineView;
    private TextView offlineHostHint;
    private ScrollView setupView;
    private TextView setupTitle;
    private EditText setupField;
    private TextView setupError;
    private LinearLayout setupSecondaryGroup;
    private boolean setupBoundMode;
    private ValueCallback<Uri[]> pending;

    @Override protected void onCreate(Bundle state) {
        nightMode = isNightMode(getResources().getConfiguration());
        setTheme(nightMode ? R.style.ReaderThemeDark : R.style.ReaderTheme);
        super.onCreate(state);

        String preset = getString(R.string.origin);
        publicMode = preset.isEmpty();
        if (publicMode) {
            String saved = getPreferences(MODE_PRIVATE).getString("origin", "");
            origin = ServerOrigin.normalize(saved);
            if (origin == null) origin = "";
        } else {
            origin = ServerOrigin.normalize(preset);
            if (origin == null) {
                finish();
                return;
            }
        }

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

        if (origin.isEmpty()) {
            showSetup(false);
            restoreSetupDraft(state);
        } else {
            attachWebView(state);
            if (state != null && state.getBoolean(STATE_OFFLINE)) {
                offline();
            }
            if (publicMode && state != null && state.getBoolean(STATE_SETUP_VISIBLE)) {
                showSetup(true);
                restoreSetupDraft(state);
            } else {
                applySurfaceColors(false);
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

    private void attachWebView(Bundle state) {
        destroyWeb();
        if (offlineHostHint != null) offlineHostHint.setText(origin);
        if (offlineView != null) offlineView.setVisibility(View.GONE);

        WebView view = new WebView(this);
        view.setBackgroundColor(nightMode ? COLOR_DARK_BG : COLOR_LIGHT_PAPER);
        root.addView(view, 0, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        web = view;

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
                Uri url = req.getUrl();
                if (url == null) return true;
                if (ServerOrigin.isSameOrigin(origin, url.toString())) return false;
                String scheme = url.getScheme();
                if (req.isForMainFrame() && req.hasGesture()
                        && ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))) {
                    launch(new Intent(Intent.ACTION_VIEW, url), 0);
                }
                return true;
            }
            @Override public void onPageCommitVisible(WebView wv, String url) {
                if (wv == web) flushCookiesIfSameOrigin(url);
            }
            @Override public void onPageFinished(WebView wv, String url) {
                if (wv == web) flushCookiesIfSameOrigin(url);
            }
            @Override public void doUpdateVisitedHistory(WebView wv, String url, boolean isReload) {
                if (wv == web) flushCookiesIfSameOrigin(url);
            }
            @Override public void onReceivedError(WebView wv, WebResourceRequest req,
                                                  WebResourceError error) {
                if (wv == web && req.isForMainFrame()) offline();
            }
            @Override public void onReceivedHttpError(WebView wv, WebResourceRequest req,
                                                      WebResourceResponse resp) {
                if (wv == web && req.isForMainFrame() && resp.getStatusCode() >= 500) offline();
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

        if (state == null || !origin.equals(state.getString(STATE_ORIGIN))
                || view.restoreState(state) == null) {
            view.loadUrl(origin + "/mobile");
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
        setupField.setSingleLine(true);
        setupField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        setupField.setImeOptions(EditorInfo.IME_ACTION_DONE);
        setupField.setHint("https://reader.example.com");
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

        Button submitButton = new Button(this);
        styleButton(submitButton, "连接阅读器", primaryButtonBackground(), Color.WHITE,
                15, Typeface.DEFAULT_BOLD, 50, 16, 12);
        submitButton.setOnClickListener(v -> submitSetup());
        LinearLayout.LayoutParams submitParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        submitParams.topMargin = dp(18);
        card.addView(submitButton, submitParams);

        setupSecondaryGroup = new LinearLayout(this);
        setupSecondaryGroup.setOrientation(LinearLayout.VERTICAL);
        setupSecondaryGroup.setVisibility(View.GONE);
        LinearLayout.LayoutParams secondaryGroupParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        secondaryGroupParams.topMargin = dp(10);
        card.addView(setupSecondaryGroup, secondaryGroupParams);

        Button cancelButton = new Button(this);
        styleButton(cancelButton, "取消", secondaryButtonBackground(), inkColor(),
                14, Typeface.create("sans-serif-medium", Typeface.NORMAL), 46, 16, 10);
        cancelButton.setOnClickListener(v -> cancelSetup());
        setupSecondaryGroup.addView(cancelButton, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        Button clearButton = new Button(this);
        styleButton(clearButton, "清除当前地址", textButtonBackground(), subColor(),
                13, Typeface.DEFAULT, 44, 12, 10);
        clearButton.setOnClickListener(v -> clearBoundServer());
        LinearLayout.LayoutParams clearParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        clearParams.topMargin = dp(6);
        setupSecondaryGroup.addView(clearButton, clearParams);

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

        return scroll;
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

        TextView title = new TextView(this);
        title.setText("暂时无法连接阅读器");
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(inkColor());
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        title.setGravity(Gravity.CENTER_HORIZONTAL);
        panel.addView(title);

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
            switchServer.setOnClickListener(v -> showSetup(true));
            LinearLayout.LayoutParams switchParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT);
            switchParams.topMargin = dp(8);
            panel.addView(switchServer, switchParams);
        }

        return scroll;
    }

    private void showSetup(boolean bound) {
        if (!publicMode || setupView == null) return;
        setupBoundMode = bound;
        setupTitle.setText(bound ? "更换阅读器地址" : "连接到阅读器");
        setupSecondaryGroup.setVisibility(bound ? View.VISIBLE : View.GONE);
        clearSetupError();
        setupField.setText(bound ? origin : "");
        setupField.setSelection(setupField.getText().length());
        if (offlineView != null) offlineView.setVisibility(View.GONE);
        if (web != null) web.setVisibility(View.INVISIBLE);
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
            setupError.setText(err);
            setupError.setVisibility(View.VISIBLE);
        }
    }

    private void submitSetup() {
        if (!publicMode || setupField == null) return;
        ServerOrigin.ParseResult parsed = ServerOrigin.parse(setupField.getText().toString());
        if (!parsed.isValid()) {
            setupError.setText(originErrorMessage(parsed.error));
            setupError.setVisibility(View.VISIBLE);
            return;
        }
        hideKeyboard();
        setupBoundMode = false;
        if (web != null && parsed.origin.equals(origin)) {
            setupView.setVisibility(View.GONE);
            applySurfaceColors(false);
            retryLoad();
            return;
        }
        origin = parsed.origin;
        getPreferences(MODE_PRIVATE).edit().putString("origin", origin).apply();
        setupView.setVisibility(View.GONE);
        applySurfaceColors(false);
        attachWebView(null);
    }

    private void cancelSetup() {
        if (!setupBoundMode || setupView == null) return;
        hideKeyboard();
        setupBoundMode = false;
        setupView.setVisibility(View.GONE);
        applySurfaceColors(false);
        if (offlineView != null) offlineView.setVisibility(View.VISIBLE);
    }

    private void clearBoundServer() {
        if (!publicMode) return;
        hideKeyboard();
        getPreferences(MODE_PRIVATE).edit().remove("origin").apply();
        origin = "";
        destroyWeb();
        showSetup(false);
    }

    private void clearSetupError() {
        if (setupError != null && setupError.getVisibility() == View.VISIBLE) {
            setupError.setText("");
            setupError.setVisibility(View.GONE);
        }
    }

    private void retryLoad() {
        if (offlineView != null) offlineView.setVisibility(View.GONE);
        if (web != null) {
            web.setVisibility(View.VISIBLE);
            web.loadUrl(origin + "/mobile");
        }
    }

    private void flushCookiesIfSameOrigin(String url) {
        if (origin != null && !origin.isEmpty() && ServerOrigin.isSameOrigin(origin, url)) {
            CookieManager.getInstance().flush();
        }
    }

    private void applySurfaceColors(boolean setupActive) {
        int bg;
        if (nightMode) {
            bg = COLOR_DARK_BG;
        } else {
            bg = setupActive ? COLOR_LIGHT_SETUP_BG : COLOR_LIGHT_PAPER;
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
        button.setPadding(dp(padHorizontalDp), dp(padVerticalDp),
                dp(padHorizontalDp), dp(padVerticalDp));
        button.setStateListAnimator(null);
        button.setElevation(0f);
        button.setBackground(background);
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

    private void offline() {
        if (offlineHostHint != null) offlineHostHint.setText(origin);
        if (web != null) web.setVisibility(View.INVISIBLE);
        if (setupView == null || setupView.getVisibility() != View.VISIBLE) {
            if (offlineView != null) offlineView.setVisibility(View.VISIBLE);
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
        if (setupView != null && setupView.getVisibility() == View.VISIBLE) {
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
        if (web != null) {
            out.putString(STATE_ORIGIN, origin);
            web.saveState(out);
        }
        boolean setupShowing = setupView != null && setupView.getVisibility() == View.VISIBLE;
        if (offlineView != null && (offlineView.getVisibility() == View.VISIBLE
                || (setupShowing && setupBoundMode))) {
            out.putBoolean(STATE_OFFLINE, true);
        }
        if (setupShowing) {
            out.putBoolean(STATE_SETUP_VISIBLE, true);
            out.putString(STATE_SETUP_INPUT, setupField.getText().toString());
            if (setupError.getVisibility() == View.VISIBLE) {
                out.putString(STATE_SETUP_ERROR, setupError.getText().toString());
            }
        }
    }

    @Override protected void onPause() {
        CookieManager.getInstance().flush();
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override protected void onStop() {
        CookieManager.getInstance().flush();
        super.onStop();
    }

    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    private void destroyWeb() {
        if (web != null) {
            CookieManager.getInstance().flush();
            web.stopLoading();
            if (root != null) root.removeView(web);
            web.destroy();
            web = null;
        }
    }

    @Override protected void onDestroy() {
        if (pending != null) {
            pending.onReceiveValue(null);
            pending = null;
        }
        destroyWeb();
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
