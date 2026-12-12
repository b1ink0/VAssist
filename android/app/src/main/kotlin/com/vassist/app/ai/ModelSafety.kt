package com.vassist.app.ai

import android.app.ActivityManager
import android.content.Context
import java.io.File

internal object ModelSafety {
    private const val MIB = 1024L * 1024
    private val modes = setOf("safe", "balanced", "expert")

    // AI config is persisted by the app. The host starts safe until hydration.
    @Volatile private var mode = "safe"

    fun configure(value: String) {
        mode = value.takeIf { it in modes } ?: "safe"
    }

    const val PRESSURE = "Android is low on memory. Close other apps or unload a model and retry."

    fun underPressure(context: Context): Boolean {
        val info = ActivityManager.MemoryInfo()
        context.getSystemService(ActivityManager::class.java).getMemoryInfo(info)
        return info.lowMemory || info.availMem <= maxOf(info.threshold, 256 * MIB)
    }

    fun outputBudget(contextSize: Int, requested: Int, messages: List<String>, media: Int): Int {
        val window = if (contextSize == 0) 4096 else contextSize
        var input = 16L + media * 512L
        for (message in messages) {
            var units = 0L
            for (char in message) units += if (char.code < 128) 1L else 4L
            input += 8L + (units + 2) / 3
        }
        require(input < window) { "Estimated prompt fills the context. Shorten the chat, reduce attachments or increase context size." }
        return minOf(requested, (window - input).toInt())
    }

    fun checkLoad(context: Context, file: File, contextSize: Int) {
        require(file.isFile && file.canRead()) { "Cannot read the selected model" }
        val projector = File(file.parentFile, "mmproj-${file.name}")
        val projectionBytes = if (file.extension.equals("gguf", true) && projector.isFile) {
            require(projector.length() > 0) { "Empty vision projector" }
            projector.length()
        } else 0L
        val info = ActivityManager.MemoryInfo()
        context.getSystemService(ActivityManager::class.java).getMemoryInfo(info)
        checkMemory(mode, file.length(), projectionBytes, contextSize,
            info.availMem, info.threshold, info.lowMemory)
    }

    fun checkMemory(mode: String, weights: Long, projector: Long, contextSize: Int,
                    available: Long, threshold: Long, lowMemory: Boolean) {
        require(mode in modes && contextSize >= 0 && weights > 0 && projector >= 0) {
            "Invalid model or context size"
        }
        check(!lowMemory && available > maxOf(threshold, 256 * MIB)) {
            "Android is low on memory. Free memory before loading the model."
        }
        if (mode == "expert") return
        // Provisional KV and execution workspace allowances for shared mobile RAM.
        val cache = (if (contextSize == 0) 4096 else contextSize) * 128L * 1024
        val reserve = if (mode == "safe") 512 * MIB else 128 * MIB
        val needed = weights + projector + cache + 256 * MIB + threshold + reserve
        check(needed <= available) {
            "${mode.replaceFirstChar { it.uppercase() }} loading estimates ${(needed + MIB - 1) / MIB} MiB including reserve. " +
                "${available / MIB} MiB available. Reduce context size, close other apps or choose a smaller model."
        }
    }
}
