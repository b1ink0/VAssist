package com.vassist.app.ai

import java.io.ByteArrayInputStream
import java.io.EOFException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class JsonRequestBodyTest {
    @Test fun fragmentedUtf8BodyStopsAtDeclaredLength() {
        val body = """{"message":"猫"}"""
        val input = object : ByteArrayInputStream((body + "!").toByteArray()) {
            override fun read(bytes: ByteArray, off: Int, len: Int) =
                super.read(bytes, off, minOf(len, 1))
        }
        assertEquals(body, readJsonBody(input, mapOf("content-length" to body.toByteArray().size.toString())))
        assertEquals('!'.code, input.read())
    }

    @Test fun rejectsTruncationAndUnsupportedFraming() {
        assertThrows(EOFException::class.java) {
            readJsonBody("{}".byteInputStream(), mapOf("content-length" to "3"))
        }
        for (headers in listOf(emptyMap(), mapOf("content-length" to "-1"),
            mapOf("content-length" to "16777217"),
            mapOf("content-length" to "2", "transfer-encoding" to "chunked"))) {
            assertThrows(IllegalArgumentException::class.java) {
                readJsonBody("{}".byteInputStream(), headers)
            }
        }
    }
}
