package com.vassist.app.ai

import org.junit.Assert.assertThrows
import org.junit.Test

class ModelSafetyTest {
    private val mib = 1024L * 1024

    @Test fun outputReservesPromptAndMediaOnce() {
        org.junit.Assert.assertEquals(487, ModelSafety.outputBudget(1024, 2048, listOf("abc"), 1))
        org.junit.Assert.assertEquals(8, ModelSafety.outputBudget(0, 8, listOf("hello"), 1))
        assertThrows(IllegalArgumentException::class.java) {
            ModelSafety.outputBudget(512, 128, listOf("hello"), 1)
        }
    }

    @Test fun safetyMarginsIncludeContextAndProjector() {
        fun check(mode: String, projection: Long = 0, context: Int = 4096) =
            ModelSafety.checkMemory(mode, 1024 * mib, projection, context, 2304 * mib, 256 * mib, false)
        assertThrows(IllegalStateException::class.java) { check("safe") }
        check("balanced")
        assertThrows(IllegalStateException::class.java) { check("balanced", 512 * mib) }
        assertThrows(IllegalStateException::class.java) { check("balanced", context = 8192) }
        check("expert", 512 * mib)
    }

    @Test fun pressureAndInvalidModelsBlockEveryMode() {
        for (mode in listOf("safe", "balanced", "expert")) {
            assertThrows(IllegalStateException::class.java) {
                ModelSafety.checkMemory(mode, mib, 0, 4096, 4096 * mib, mib, true)
            }
            assertThrows(IllegalStateException::class.java) {
                ModelSafety.checkMemory(mode, mib, 0, 4096, 512 * mib, 512 * mib, false)
            }
            assertThrows(IllegalArgumentException::class.java) {
                ModelSafety.checkMemory(mode, 0, 0, 4096, 4096 * mib, mib, false)
            }
        }
    }
}
