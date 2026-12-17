package com.cinematic.rebuild

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.webkit.*
import android.widget.FrameLayout
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : Activity() {
    private lateinit var webView: WebView
    private lateinit var scraperWebView: WebView
    private lateinit var rootLayout: FrameLayout
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private val executor = Executors.newCachedThreadPool()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var torrProcess: Process? = null

    private val appUrl = "https://cinematic-rebuild.savostam11.workers.dev"
    private val commonUa = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.parseColor("#141218")
        window.navigationBarColor = Color.parseColor("#141218")

        CookieManager.getInstance().setAcceptCookie(true)

        rootLayout = FrameLayout(this)
        rootLayout.setBackgroundColor(Color.parseColor("#141218"))

        // Скрытый WebView для автоматического прохождения JS-проверки Anubis
        scraperWebView = WebView(this).apply {
            alpha = 0f
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.userAgentString = commonUa
            webViewClient = WebViewClient()
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(scraperWebView, true)

        webView = WebView(this)
        webView.setBackgroundColor(Color.parseColor("#141218"))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = commonUa
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        webView.addJavascriptInterface(NativeBridge(), "NativeApp")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                if (request?.isForMainFrame != true) return false
                val host = request.url?.host ?: return true
                return !(host.endsWith("workers.dev") || host == "localhost")
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (customView != null) { callback?.onCustomViewHidden(); return }
                customView = view
                customViewCallback = callback
                rootLayout.addView(view, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
                ))
                webView.visibility = View.GONE
            }

            override fun onHideCustomView() {
                customView?.let { rootLayout.removeView(it) }
                customView = null
                customViewCallback?.onCustomViewHidden()
                webView.visibility = View.VISIBLE
            }
        }

        rootLayout.addView(scraperWebView, FrameLayout.LayoutParams(1, 1))
        rootLayout.addView(webView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ))
        setContentView(rootLayout)
        startEmbeddedTorrServer()
        webView.loadUrl(appUrl)
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (customView != null) {
            webView.webChromeClient?.onHideCustomView()
        } else if (webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }

    private fun startEmbeddedTorrServer() {
        executor.execute {
            try {
                val bin = File(applicationInfo.nativeLibraryDir, "libtorrserver.so")
                if (!bin.exists()) return@execute
                val dataDir = File(filesDir, "torrserver").apply { mkdirs() }
                torrProcess?.destroy()
                torrProcess = ProcessBuilder(bin.absolutePath, "-p", "8090", "-d", dataDir.absolutePath)
                    .redirectErrorStream(true)
                    .start()
            } catch (_: Exception) {}
        }
    }

    override fun onDestroy() {
        torrProcess?.destroy()
        super.onDestroy()
    }

    private fun evalJs(js: String) {
        runOnUiThread { webView.evaluateJavascript(js, null) }
    }

    private fun resolveNative(reqId: String, out: JSONObject) {
        val b64 = Base64.encodeToString(out.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        evalJs("window.__nativeResolve && window.__nativeResolve('$reqId', '$b64')")
    }

    inner class NativeBridge {
        @JavascriptInterface
        fun getVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun copyText(text: String) {
            runOnUiThread {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("CinematicLogs", text))
            }
        }

        @JavascriptInterface
        fun fetchAsync(reqId: String, urlStr: String, method: String, headersJson: String, body: String) {
            executor.execute {
                val out = JSONObject()
                try {
                    val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                        requestMethod = if (method.isBlank()) "GET" else method
                        instanceFollowRedirects = true
                        connectTimeout = 15000
                        readTimeout = 15000
                        setRequestProperty("User-Agent", commonUa)
                        val cookie = CookieManager.getInstance().getCookie(urlStr)
                        if (!cookie.isNullOrBlank()) setRequestProperty("Cookie", cookie)
                    }
                    if (headersJson.isNotBlank()) {
                        val h = JSONObject(headersJson)
                        h.keys().forEach { k -> conn.setRequestProperty(k, h.getString(k)) }
                    }
                    if (body.isNotBlank() && conn.requestMethod != "GET") {
                        conn.doOutput = true
                        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
                    }
                    val code = conn.responseCode
                    val stream = if (code in 200..399) conn.inputStream else conn.errorStream
                    val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                    out.put("status", code)
                    out.put("url", conn.url.toString())
                    out.put("body", text)
                } catch (e: Exception) {
                    out.put("status", 0)
                    out.put("error", e.message ?: "Network error")
                }
                resolveNative(reqId, out)
            }
        }

        @JavascriptInterface
        fun fetchPageWithJs(reqId: String, urlStr: String) {
            runOnUiThread {
                var finished = false
                var attempts = 0
                scraperWebView.loadUrl(urlStr)

                val poll = object : Runnable {
                    override fun run() {
                        if (finished) return
                        attempts++
                        scraperWebView.evaluateJavascript("document.documentElement ? document.documentElement.outerHTML : ''") { raw ->
                            if (finished) return@evaluateJavascript
                            val html = try {
                                if (raw != null && raw.startsWith("\"")) JSONObject("{\"v\":$raw}").getString("v") else ""
                            } catch (_: Exception) { "" }

                            val ready = html.contains("initCDNMoviesEvents") || html.contains("initCDNSeriesEvents")
                            if (ready || attempts >= 22) {
                                finished = true
                                CookieManager.getInstance().flush()
                                val out = JSONObject()
                                out.put("status", if (html.isNotEmpty()) 200 else 0)
                                out.put("url", scraperWebView.url ?: urlStr)
                                out.put("body", html)
                                resolveNative(reqId, out)
                            } else {
                                mainHandler.postDelayed(this, 700)
                            }
                        }
                    }
                }
                mainHandler.postDelayed(poll, 1200)
            }
        }

        @JavascriptInterface
        fun downloadAndInstall(apkUrl: String) {
            executor.execute {
                try {
                    val conn = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
                        instanceFollowRedirects = true
                        connectTimeout = 20000
                        readTimeout = 30000
                    }
                    val total = conn.contentLengthLong
                    val outFile = File(getExternalFilesDir(null), "CinematicRebuild-update.apk")
                    conn.inputStream.use { input ->
                        FileOutputStream(outFile).use { output ->
                            val buf = ByteArray(8192)
                            var downloaded = 0L
                            var lastPct = -1
                            while (true) {
                                val read = input.read(buf)
                                if (read == -1) break
                                output.write(buf, 0, read)
                                downloaded += read
                                val pct = if (total > 0) ((downloaded * 100) / total).toInt() else 50
                                if (pct != lastPct) {
                                    lastPct = pct
                                    evalJs("window.__onUpdateProgress && window.__onUpdateProgress($pct, 'downloading')")
                                }
                            }
                        }
                    }
                    evalJs("window.__onUpdateProgress && window.__onUpdateProgress(100, 'installing')")
                    val uri = FileProvider.getUriForFile(this@MainActivity, "${BuildConfig.APPLICATION_ID}.fileprovider", outFile)
                    val intent = Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(uri, "application/vnd.android.package-archive")
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    startActivity(intent)
                } catch (e: Exception) {
                    val msg = (e.message ?: "Ошибка").replace("'", "")
                    evalJs("window.__onUpdateProgress && window.__onUpdateProgress(-1, '$msg')")
                }
            }
        }
    }
}
