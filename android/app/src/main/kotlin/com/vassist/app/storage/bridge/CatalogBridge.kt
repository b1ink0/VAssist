package com.vassist.app.storage.bridge

import com.vassist.app.storage.sqlite.CatalogStore
import com.vassist.app.storage.sqlite.ChatConflict

import android.webkit.WebView
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import org.json.JSONObject

internal object CatalogBridge {
    private val worker = Executors.newSingleThreadScheduledExecutor()
    private var store: CatalogStore? = null
    private var cleanup: ScheduledFuture<*>? = null

    private fun scheduleCleanup(owner: CatalogStore, delay: Long) {
        cleanup?.cancel(false)
        cleanup = worker.schedule({
            owner.collect()
            if (owner.hasTransfers) scheduleCleanup(owner, 125)
        }, delay, TimeUnit.SECONDS)
    }

    fun attach(webView: WebView, origin: String) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return
        val app = webView.context.applicationContext
        WebViewCompat.addWebMessageListener(webView, "VAssistCatalog", setOf(origin)) {
            view, message, _, isMainFrame, proxy ->
            if (!isMainFrame || view.url?.substringBefore('?')?.substringBefore('#') != "$origin/index.html" ||
                message.type != WebMessageCompat.TYPE_ARRAY_BUFFER) return@addWebMessageListener
            val bytes = message.arrayBuffer ?: return@addWebMessageListener
            worker.execute {
                val reply = JSONObject()
                var binary: ByteArray? = null
                try {
                    val frame = ByteBuffer.wrap(bytes)
                    val length = frame.int
                    require(length in 1..frame.remaining())
                    val header = ByteArray(length)
                    frame.get(header)
                    val request = JSONObject(String(header, Charsets.UTF_8))
                    reply.put("seq", request.getInt("seq"))
                    val owner = store ?: CatalogStore(File(app.noBackupFilesDir, "assets")).also { store = it }
                    try {
                        val result = owner.handle(request, frame)
                        if (result is ByteArray) binary = result else reply.put("result", result)
                    } finally {
                        when (request.getString("op")) {
                            "records" -> if (owner.needsCollection && cleanup?.isDone != false) scheduleCleanup(owner, 5)
                            "read", "write" -> if (owner.hasTransfers && cleanup?.isDone != false) {
                                scheduleCleanup(owner, 125)
                            }
                            "remove", "clear", "abort", "save" -> scheduleCleanup(owner, 5)
                        }
                    }
                } catch (_: ChatConflict) {
                    reply.put("result", "conflict")
                } catch (_: Exception) {
                    reply.put("error", true)
                }
                val data = binary
                val text = if (data == null) reply.toString() else ""
                view.post {
                    runCatching {
                        if (data != null) proxy.postMessage(data) else proxy.postMessage(text)
                    }
                }
            }
        }
    }
}
