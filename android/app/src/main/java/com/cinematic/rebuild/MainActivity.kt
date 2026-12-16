package com.cinematic.rebuild

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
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
    private lateinit var rootLayout: FrameLayout
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private val executor = Executors.newCachedThreadPool()

    private val appUrl = "https://cinematic-rebuild.savostam11.workers.dev"

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.parseColor("#141218")
        window.navigationBarColor = Color.parseColor("#141218")

        rootLayout = FrameLayout(this)
        rootLayout.setBackgroundColor(Color.parseColor("#141218"))

        webView = WebView(this)
        webView.setBackgroundColor(Color.parseColor("#141218"))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            userAgentString = "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
        }

        webView.addJavascriptInterface(NativeBridge(), "NativeApp")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val host = request?.url?.host ?: return true
                // Блокируем любые рекламные редиректы на сторонние домены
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

        rootLayout.addView(webView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT
        ))
        setContentView(rootLayout)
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

    private fun evalJs(js: String) {
        runOnUiThread { webView.evaluateJavascript(js, null) }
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
                        setRequestProperty("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36")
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
                val b64 = Base64.encodeToString(out.toString().toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
                evalJs("window.__nativeResolve && window.__nativeResolve('$reqId', '$b64')")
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
