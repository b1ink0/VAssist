package com.vassist.app.storage

import com.vassist.app.storage.sqlite.ProfileStore
import com.vassist.app.storage.sqlite.ProfileConflict

import android.database.sqlite.SQLiteDatabase
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.security.KeyStore
import java.util.UUID
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileStoreTest {
    @Test
    fun encryptedRestartConflictAndClear() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val alias = "vassist.test.${UUID.randomUUID()}"
        val file = File(context.noBackupFilesDir, "$alias.sqlite")
        val prompt = "private-profile-" + "x".repeat(2300000)
        val values = JSONObject().put("aiConfig", JSONObject().put("systemPrompt", prompt).toString())
        val seed = JSONObject().put("op", "write").put("revision", 0)
            .put("key", "aiConfig").put("value", values.getString("aiConfig"))
        val read = JSONObject().put("op", "read")
        try {
            ProfileStore(file, alias).use { store ->
                assertEquals(0L, (store.handle(read) as JSONObject).getLong("revision"))
                assertEquals(1L, (store.handle(seed) as JSONObject).getLong("revision"))
                assertEquals("unchanged", store.handle(JSONObject().put("op", "read").put("knownRevision", 1)))
            }
            assertFalse(file.readBytes().toString(Charsets.ISO_8859_1).contains("private-profile-"))
            ProfileStore(file, alias).use { store ->
                val snapshot = store.handle(read) as JSONObject
                assertEquals(values.getString("aiConfig"), snapshot.getJSONObject("values").getString("aiConfig"))
                val write = JSONObject().put("op", "write").put("revision", 1)
                    .put("key", "uiConfig").put("value", """{"theme":"dark"}""")
                assertEquals(2L, (store.handle(write) as JSONObject).getLong("revision"))
                assertTrue(runCatching { store.handle(write) }.exceptionOrNull() is ProfileConflict)
                val clear = JSONObject().put("op", "clear").put("revision", 2)
                assertEquals(3L, (store.handle(clear) as JSONObject).getLong("revision"))
                assertEquals(0, (store.handle(read) as JSONObject).getJSONObject("values").length())
            }
        } finally {
            SQLiteDatabase.deleteDatabase(file)
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
        }
    }
}
