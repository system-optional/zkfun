




























package fun.zkfun.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    private static final String TAG = "zkfun";
    private static final int BACKGROUND = 0xFF0B0E0D;
    private static final int REQUEST_FILE = 1;
    private static final int REQUEST_SAVE = 2;

    private static final int FLAG_REQUIRE_NON_BROWSER = 0x00000400;

    private WebView webView;
    private volatile SiteServer site;
    private final CountDownLatch siteReady = new CountDownLatch(1);

    private static final AtomicBoolean UPDATING = new AtomicBoolean(false);
    private ValueCallback<Uri[]> fileCallback;

    private byte[] pendingExport;

    private Object backCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prepareSite();

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BACKGROUND);

        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                v.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
                return insets.consumeSystemWindowInsets();
            }
        });
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);
        configure(webView.getSettings());
        webView.setWebViewClient(new SiteClient());
        webView.setWebChromeClient(new FileChooserClient());
        webView.setDownloadListener(new ExportDownloads());
        root.addView(webView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        webView.requestFocus();
        if (savedInstanceState != null) webView.restoreState(savedInstanceState);
        if (webView.getUrl() == null) webView.loadUrl(startUrlFor(getIntent()));
        registerBackCallback();
    }






    private void prepareSite() {
        final File storeRoot = new File(getFilesDir(), "verified-site");
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                String bundledConfig = null;
                try {
                    bundledConfig = readAsset("zkfun-site.json");
                    BundledSiteFiles bundled = new BundledSiteFiles(getAssets());
                    try {
                        SiteSelection selection = SiteSelection.choose(new VerifiedSiteStore(storeRoot), Config.BUNDLE_KEY, bundled, bundledConfig);
                        site = new SiteServer(selection.files, selection.configJson);
                    } catch (Throwable e) {
                        Log.w(TAG, "downloaded copy unusable, serving the bundled copy");
                        site = new SiteServer(bundled, bundledConfig);
                    }
                } catch (Throwable e) {

                    Log.e(TAG, "site files unreadable: " + e);
                    runOnUiThread(new Runnable() { @Override public void run() { finish(); } });
                } finally {
                    siteReady.countDown();
                }
                if (site != null) startUpdate(storeRoot, bundledConfig);
            }
        }, "zkfun-site-prepare");
        t.setDaemon(true);
        t.start();
    }






    private static void startUpdate(File storeRoot, String bundledConfig) {
        if (!UPDATING.compareAndSet(false, true)) return;
        try {
            SiteUpdater updater = UpdateConfig.create(storeRoot, Config.SNS_NAME, Config.BUNDLE_KEY, Config.BUNDLED_RECORD, Config.PUBLISHER, bundledConfig, Config.BUNDLED_SEQUENCE);
            if (updater == null) return;
            SiteUpdater.Outcome outcome = updater.run();
            Log.i(TAG, "site update: " + outcome + " (name lookup: " + updater.detail + ")");
        } catch (Throwable e) {
            Log.w(TAG, "site update: ERROR");
        } finally {
            UPDATING.set(false);
        }
    }

    private static void configure(WebSettings s) {
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSaveFormData(false);


        s.setUserAgentString(s.getUserAgentString() + " Solana Mobile Web Shell");
    }

    private String readAsset(String name) throws IOException {
        InputStream in = getAssets().open(name);
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } finally {
            in.close();
        }
    }


    private static String startUrlFor(Intent intent) {
        Uri data = intent == null ? null : intent.getData();
        if (data != null && SitePaths.isSiteUrl(data.getScheme(), data.getHost(), data.getPort(), data.getUserInfo(), Config.HOST)) return data.toString();
        return Config.START_URL;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (webView != null && intent.getData() != null) webView.loadUrl(startUrlFor(intent));
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }






    private void handleBack() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else moveTaskToBack(true);
    }


    @Override
    public void onBackPressed() {
        handleBack();
    }





    private void registerBackCallback() {
        if (Build.VERSION.SDK_INT < 33) return;
        try {
            Class<?> cb = Class.forName("android.window.OnBackInvokedCallback");
            Object proxy = java.lang.reflect.Proxy.newProxyInstance(cb.getClassLoader(), new Class<?>[] { cb }, new java.lang.reflect.InvocationHandler() {
                @Override
                public Object invoke(Object p, java.lang.reflect.Method m, Object[] a) {
                    if ("onBackInvoked".equals(m.getName())) runOnUiThread(new Runnable() { @Override public void run() { handleBack(); } });
                    else if ("equals".equals(m.getName())) return Boolean.valueOf(p == a[0]);
                    else if ("hashCode".equals(m.getName())) return Integer.valueOf(System.identityHashCode(p));
                    else if ("toString".equals(m.getName())) return "zkfun back callback";
                    return null;
                }
            });
            Object dispatcher = Activity.class.getMethod("getOnBackInvokedDispatcher").invoke(this);
            dispatcher.getClass().getMethod("registerOnBackInvokedCallback", int.class, cb).invoke(dispatcher, 0 , proxy);
            backCallback = proxy;
        } catch (Throwable e) {
            Log.w(TAG, "back callback not registered: " + e.getClass().getSimpleName());
        }
    }

    private void unregisterBackCallback() {
        if (backCallback == null) return;
        try {
            Object dispatcher = Activity.class.getMethod("getOnBackInvokedDispatcher").invoke(this);
            dispatcher.getClass().getMethod("unregisterOnBackInvokedCallback", Class.forName("android.window.OnBackInvokedCallback")).invoke(dispatcher, backCallback);
        } catch (Throwable e) {
            Log.w(TAG, "back callback not unregistered: " + e.getClass().getSimpleName());
        }
        backCallback = null;
    }

    @Override
    protected void onDestroy() {
        unregisterBackCallback();
        pendingExport = null;
        if (fileCallback != null) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        if (webView != null) {
            webView.setWebViewClient(null);
            webView.setWebChromeClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }


    private SiteServer awaitSite() {
        try {
            siteReady.await(60, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return site;
    }

    private static boolean isSite(Uri u) {
        return SitePaths.isSiteUrl(u.getScheme(), u.getHost(), u.getPort(), u.getUserInfo(), Config.HOST);
    }


    private final class SiteClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (isSite(u)) {
                SiteServer s = awaitSite();
                if (s == null) return new WebResourceResponse("text/plain", "utf-8", 503, "Service Unavailable", new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
                return s.respond(request.getMethod(), u);
            }


            if (request.isForMainFrame()) {
                Log.w(TAG, "blocked main-frame request to " + u.getScheme() + ":" + u.getHost());
                return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", new HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
            }
            return null;
        }

        @Override
        public void onPageFinished(WebView view, String url) {


            if (isSite(Uri.parse(url))) view.evaluateJavascript("document.documentElement.dataset.zkfunApp='1'", null);
        }



        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri u = request.getUrl();
            if (isSite(u)) return false;
            if (!request.isForMainFrame()) {
                Log.w(TAG, "refused frame navigation to " + u.getScheme() + ":" + u.getHost());
                return true;
            }
            if (isWalletLaunch(u)) {
                openWallet(u);
                return true;
            }

            if ("https".equals(u.getScheme()) && request.hasGesture()) openExternal(u);
            else Log.w(TAG, "refused navigation to " + u.getScheme() + ":" + u.getHost());
            return true;
        }
    }





    static boolean isWalletLaunch(Uri u) {
        String scheme = u.getScheme();
        String path = u.getPath();
        if (path == null || u.getFragment() != null || u.getUserInfo() != null) return false;
        boolean app = "solana-wallet".equals(scheme) && "/v1/associate/local".equals(path) && u.getHost() == null;
        boolean web = "https".equals(scheme) && u.getHost() != null && (path.equals("/v1/associate/local") || path.endsWith("/v1/associate/local")) && u.getPort() == -1;
        if (!app && !web) return false;
        String association = u.getQueryParameter("association");
        String port = u.getQueryParameter("port");
        if (association == null || association.length() < 80 || association.length() > 120 || port == null) return false;
        try {
            int p = Integer.parseInt(port);
            return p >= 49152 && p <= 65535;
        } catch (NumberFormatException e) {
            return false;
        }
    }

    private void openWallet(Uri u) {
        boolean web = "https".equals(u.getScheme());
        if (web && Build.VERSION.SDK_INT < 30) {
            Log.w(TAG, "refused https wallet link: this Android cannot require a non-browser app");
            return;
        }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, u);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            if (web) i.addFlags(FLAG_REQUIRE_NON_BROWSER);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "no wallet app handles " + u.getScheme() + " association links");
            return;
        }


        if (webView != null) webView.evaluateJavascript("window.dispatchEvent(new Event('blur'))", null);
    }

    private void openExternal(Uri u) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, u);
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "no app opens " + u.getScheme() + " links");
        }
    }



    private final class FileChooserClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            ArrayList<String> types = new ArrayList<String>();
            String[] accept = params.getAcceptTypes();
            for (int k = 0; accept != null && k < accept.length; k++) {
                for (String part : accept[k].split(",")) {
                    String t = part.trim().toLowerCase(java.util.Locale.ROOT);
                    if (t.startsWith(".")) t = MimeTypeMap.getSingleton().getMimeTypeFromExtension(t.substring(1));
                    if (t != null && t.indexOf('/') > 0 && !types.contains(t)) types.add(t);
                }
            }
            i.setType(types.size() == 1 ? types.get(0) : "*/*");
            if (types.size() > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(i, REQUEST_FILE);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                callback.onReceiveValue(null);
                Log.w(TAG, "no app can pick a file");
            }
            return true;
        }
    }



    private final class ExportDownloads implements android.webkit.DownloadListener {
        @Override
        public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
            String b64 = ExportSave.base64Of(url);
            if (b64 == null) {
                Log.w(TAG, "download refused");
                return;
            }
            byte[] bytes;
            try {
                bytes = Base64.decode(b64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                Log.w(TAG, "download refused");
                return;
            }
            if (bytes.length == 0 || bytes.length > ExportSave.MAX_BYTES) {
                Log.w(TAG, "download refused");
                return;
            }
            if (pendingExport != null) tellPageSaved(false);
            pendingExport = bytes;
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("application/json");
            i.putExtra(Intent.EXTRA_TITLE, ExportSave.safeName(URLUtil.guessFileName(url, contentDisposition, "application/json"), new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT).format(new java.util.Date())));
            try {
                startActivityForResult(i, REQUEST_SAVE);
                Log.i(TAG, "save box opened, " + bytes.length + " bytes");
            } catch (ActivityNotFoundException e) {
                pendingExport = null;
                Log.w(TAG, "no app can save a file");
                tellPageSaved(false);
            }
        }
    }


    private void tellPageSaved(boolean saved) {
        if (webView != null) webView.evaluateJavascript(ExportSave.savedScript(saved), null);
    }

    private void finishSave(int resultCode, Intent data) {
        byte[] bytes = pendingExport;
        pendingExport = null;
        boolean saved = false;
        Uri target = data == null ? null : data.getData();
        if (bytes != null && resultCode == RESULT_OK && target != null) {
            try {
                OutputStream out = getContentResolver().openOutputStream(target);
                if (out != null) {
                    try {
                        out.write(bytes);
                        out.flush();
                        saved = true;
                    } finally {
                        out.close();
                    }
                }
            } catch (Throwable e) {
                Log.w(TAG, "export write failed: " + e.getClass().getSimpleName());
            }
        }
        Log.i(TAG, "export " + (saved ? "saved" : "not saved"));
        tellPageSaved(saved);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_SAVE) {
            finishSave(resultCode, data);
            return;
        }
        if (requestCode != REQUEST_FILE || fileCallback == null) return;
        Uri[] picked = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
        Log.i(TAG, "file picker returned " + (picked == null ? 0 : picked.length) + " file(s), resultCode " + resultCode);
        fileCallback.onReceiveValue(picked);
        fileCallback = null;
    }
}
