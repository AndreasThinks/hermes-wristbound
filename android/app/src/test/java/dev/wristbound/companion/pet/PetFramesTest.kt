package dev.wristbound.companion.pet

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PetFramesTest {
    /**
     * A 9-row Codex sheet with a filled square in each drawn cell: [frames] cells per row, the
     * square at a different spot per row so the shared bounds span them all.
     */
    private fun sheet(frames: Int = 6, color: Int = 0xFFAA55FF.toInt(), rows: Int = 9): PetSheet {
        val w = PetFrames.CELL_W * 8
        val h = PetFrames.CELL_H * rows
        val px = IntArray(w * h)
        for (row in 0 until rows) for (col in 0 until frames) {
            val x0 = col * PetFrames.CELL_W + 40 + row
            val y0 = row * PetFrames.CELL_H + 50
            for (y in y0 until y0 + 100) for (x in x0 until x0 + 80) {
                // A black rim (dark grey on the watch) and a black stripe inside (stays black).
                val edge = y < y0 + 4 || y >= y0 + 96 || x < x0 + 4 || x >= x0 + 76
                val stripe = y in y0 + 40 until y0 + 52
                px[y * w + x] = if (edge || stripe) 0xFF000000.toInt() else color
            }
        }
        return PetSheet(w, h, px)
    }

    private class Blob(val bytes: ByteArray) {
        fun u(i: Int) = bytes[i].toInt() and 0xFF
        val w get() = u(1)
        val h get() = u(2)
        val frames get() = u(3)
        val colours get() = u(4)
        fun palette() = (0 until colours).map { u(5 + it) }
        fun frame(n: Int): IntArray {
            val offsets = 5 + colours
            val data = offsets + frames * 2
            var p = data + (u(offsets + n * 2) or (u(offsets + n * 2 + 1) shl 8))
            val out = IntArray(w * h)
            var i = 0
            while (i < out.size) {
                val b = u(p++)
                repeat((b shr 4) + 1) { if (i < out.size) out[i++] = b and 0x0F }
            }
            return out
        }
    }

    @Test
    fun liftsSoftColoursAndGreysTheNearGreys() {
        // The owl's teal snapped channel by channel came out a muddy grey-green.
        assertEquals(PetFrames.gcolor(0, 2, 1), PetFrames.nearest(PetFrames.lift(0x32C47C)))
        // Shading that is almost grey becomes grey, not a coloured speck.
        val g = PetFrames.lift(0x8A8090)
        assertEquals((g shr 16) and 0xFF, g and 0xFF)
        assertEquals(PetFrames.gcolor(0, 0, 0), PetFrames.nearest(PetFrames.lift(0x101010)))
        assertEquals(PetFrames.gcolor(3, 3, 3), PetFrames.nearest(PetFrames.lift(0xFAFAFA)))
    }

    @Test
    fun findsRowsByHermesNames() {
        val s = sheet()
        assertEquals(0, PetFrames.rowFor(s, PetState.IDLE))
        assertEquals(7, PetFrames.rowFor(s, PetState.RUN)) // "running", not running-right
        assertEquals(3, PetFrames.rowFor(s, PetState.WAVE))
        assertEquals(8, PetFrames.rowFor(s, PetState.REVIEW))
        val legacy = sheet(rows = 8)
        assertEquals(2, PetFrames.rowFor(legacy, PetState.RUN))
        assertEquals(4, PetFrames.rowFor(legacy, PetState.REVIEW))
        assertEquals("waiting is not in a legacy sheet", 0, PetFrames.rowFor(legacy, PetState.WAITING))
    }

    @Test
    fun colourAnimationFitsTheBoxAndKeepsTheOutline() {
        val blob = Blob(PetFrames.animation(sheet(), PetState.IDLE, PetDisplay(63, 4, 6000)))
        assertEquals(PetFrames.VERSION, blob.u(0))
        assertEquals(6, blob.frames)
        assertTrue(blob.w <= 63 && blob.h <= 63)
        assertEquals("tall pet fills the height", 63, blob.h)
        val palette = blob.palette()
        assertEquals(0, palette[0])
        assertTrue("violet stays violet, a little richer", palette.any { it == PetFrames.gcolor(1, 0, 3) || it == PetFrames.gcolor(2, 0, 3) })
        assertTrue("black rim drawn as dark grey", PetFrames.gcolor(1, 1, 1) in palette)
        assertTrue("black inside stays black", PetFrames.gcolor(0, 0, 0) in palette)
        val f = blob.frame(0)
        assertTrue(f.any { it == 0 } || f.all { it != 0 })
        assertTrue(f.count { it != 0 } > f.size / 2)
    }

    @Test
    fun blackAndWhiteIsOutlineAndLight() {
        val blob = Blob(PetFrames.animation(sheet(color = 0xFFFFFFFF.toInt()), PetState.IDLE, PetDisplay(63, 1, 6000)))
        assertEquals(listOf(0, 0xC0, 0xFF), blob.palette())
        val f = blob.frame(0)
        assertTrue(f.all { it in 0..2 })
        assertTrue("mostly white", f.count { it == 2 } > f.count { it == 1 })
    }

    @Test
    fun shrinksUntilItFits() {
        // A noisy sheet that does not compress: the limit forces fewer colours, frames or pixels.
        val s = sheet()
        val rnd = java.util.Random(1)
        for (i in s.pixels.indices) if (s.pixels[i] != 0) s.pixels[i] = (0xFF shl 24) or rnd.nextInt(0xFFFFFF)
        val blob = PetFrames.animation(s, PetState.IDLE, PetDisplay(63, 4, 2000))
        assertTrue("${blob.size}", blob.size <= 2000)
    }

    @Test
    fun runLengthCapsRunsAtSixteen() {
        val coded = PetFrames.runLength(IntArray(20) { 3 } + intArrayOf(0))
        assertArrayEquals(byteArrayOf(0xF3.toByte(), 0x33, 0x00), coded)
    }

    @Test
    fun countsOnlyDrawnCells() {
        val s = sheet(frames = 4)
        assertEquals(listOf(0, 1, 2, 3), PetFrames.cellsInRow(s, 0))
        val named = PetSheet(s.width, s.height, s.pixels, framesByRow = mapOf("idle" to 2))
        assertEquals(listOf(0, 1), PetFrames.cellsInRow(named, 0))
    }
}
