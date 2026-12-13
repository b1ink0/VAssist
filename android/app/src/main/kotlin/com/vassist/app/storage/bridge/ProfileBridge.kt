package com.vassist.app.storage.bridge

import com.vassist.app.storage.sqlite.ProfileStore
import com.vassist.app.storage.sqlite.ProfileConflict

import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.vassist.app.webview.RendererWebView
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONObject

internal object ProfileBridge {
    private const val ORIGIN = "https://${RendererWebView.ASSET_LOADER_DOMAIN}"
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var store: ProfileStore? = null

    // Missing bundled scripts must never fall through to the public network
    // under the origin that has access to private settings.
    fun localResponse(uri: Uri, response: WebResourceResponse?): WebResourceResponse? {
        if (response != null || uri.host != RendererWebView.ASSET_LOADER_DOMAIN) return response
        return WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), null)
    }

    fun attach(webView: WebView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        CatalogBridge.attach(webView, ORIGIN)
        val app = webView.context.applicationContext
        WebViewCompat.addWebMessageListener(webView, "VAssistProfile", setOf(ORIGIN)) {
            view, message, _, isMainFrame, proxy ->
            if (!isMainFrame || view.url?.substringBefore('?')?.substringBefore('#') != "$ORIGIN/index.html") {
                return@addWebMessageListener
            }
            val raw = message.data ?: return@addWebMessageListener
            worker.execute {
                val reply = JSONObject()
                try {
                    val request = JSONObject(raw)
                    reply.put("id", request.getLong("id"))
                    val owner = store ?: ProfileStore(
                        File(app.noBackupFilesDir, "profile.sqlite"), "vassist.profile.v1"
                    ).also { store = it }
                    reply.put("result", owner.handle(request))
                } catch (_: ProfileConflict) {
                    reply.put("error", "conflict")
                } catch (_: Exception) {
                    reply.put("error", "storage")
                }
                val encoded = reply.toString()
                main.post {
                    // The originating document may have gone away during a committed write.
                    runCatching { proxy.postMessage(encoded) }
                }
            }
        }
    }
}
