package com.vassist.app.ai

import java.io.DataInputStream
import java.io.InputStream

internal fun readJsonBody(input: InputStream, headers: Map<String, String>): String {
    require("transfer-encoding" !in headers) { "Use Content-Length for local JSON requests" }
    val length = headers["content-length"]?.toLongOrNull()
    require(length != null && length > 0) { "Expected a positive Content-Length" }
    require(length <= 16 * 1024 * 1024) { "Request exceeds 16 MiB. Reduce attachment size or history." }
    val bytes = ByteArray(length.toInt())
    DataInputStream(input).readFully(bytes)
    return bytes.toString(Charsets.UTF_8)
}
