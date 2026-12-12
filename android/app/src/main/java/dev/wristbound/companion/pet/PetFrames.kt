package dev.wristbound.companion.pet

import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Turns a Hermes pet sprite sheet into animations a Pebble can draw (docs/PROTOCOL.md, "Pet
 * animations").
 *
 * Every frame is cropped to the box the pet uses across the whole sheet (so it stands still
 * between animations), shrunk to fit the watch's box with an area average, given a little more
 * colour (Pebble's screen is paler than a phone's) and snapped to Pebble's 64 colours. Colour
 * watches get up to 15 colours per animation, the most used kept and the rest moved to the
 * nearest; black stays black, with a dark grey rim where it meets the black screen. Black-and-white watches get the pet's outline and light parts in white, its
 * darkest quarter in black. The watch draws every pixel doubled.
 *
 * An animation that comes out larger than the watch takes is redone with fewer colours, then
 * fewer frames, then smaller, until it fits.
 */
object PetFrames {
    const val CELL_W = 192
    const val CELL_H = 208
    const val MAX_FRAMES = 6
    const val VERSION = 1

    /** Codex and petdex 9-row sheets; older ones have 8 (agent/pet/constants.py). */
    val CODEX_ROWS = listOf("idle", "running-right", "running-left", "waving", "jumping", "failed", "waiting", "running", "review")
    val LEGACY_ROWS = listOf("idle", "wave", "run", "failed", "review", "jump", "extra1", "extra2")

    private const val ALPHA_SOLID = 128
    private const val ALPHA_BOX = 64

    /** The sheet row an animation lives in; idle (row 0) when the sheet has none for it. */
    fun rowFor(sheet: PetSheet, state: PetState): Int {
        val rows = rowNames(sheet)
        return state.rowNames.firstNotNullOfOrNull { name -> rows.indexOf(name).takeIf { it >= 0 } } ?: 0
    }

    private fun rowNames(sheet: PetSheet): List<String> = sheet.stateRows.ifEmpty {
        if (sheet.height / CELL_H >= CODEX_ROWS.size) CODEX_ROWS else LEGACY_ROWS
    }

    /** One animation for [display]: the bytes the watch keeps (see the format in docs/PROTOCOL.md). */
    fun animation(sheet: PetSheet, state: PetState, display: PetDisplay, bounds: Bounds = bounds(sheet)): ByteArray {
        val row = rowFor(sheet, state)
        val cells = cellsInRow(sheet, row)
        var colours = if (display.color) 15 else 2
        var frames = cells
        var box = display.box
        while (true) {
            val blob = encode(sheet, bounds, row, frames, box, colours, display.color)
            if (blob.size <= display.maxBytes) return blob
            when {
                display.color && colours > 4 -> colours = if (colours > 8) 8 else 4
                frames.size > 2 -> frames = frames.filterIndexed { i, _ -> i % 2 == 0 }
                box > 24 -> box = (box * 0.85).roundToInt()
                else -> return blob // cannot shrink further; the watch refuses it and shows idle
            }
        }
    }

    /** The cells of [row] that hold a drawing, at most [MAX_FRAMES]. */
    fun cellsInRow(sheet: PetSheet, row: Int): List<Int> {
        val columns = sheet.width / CELL_W
        val named = rowNames(sheet).getOrNull(row)?.let { sheet.framesByRow[it] }
        val drawn = (0 until columns).filter { col -> cellBounds(sheet, col, row) != null }
        val count = (named ?: drawn.size).coerceIn(1, MAX_FRAMES)
        return (drawn.ifEmpty { listOf(0) }).take(count)
    }

    /** The part of a cell the pet occupies, across the whole sheet. */
    data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
        val width get() = right - left
        val height get() = bottom - top
    }

    /** The box the pet fills across every cell of the sheet; the whole cell for an empty sheet. */
    fun bounds(sheet: PetSheet): Bounds {
        var b: Bounds? = null
        for (row in 0 until sheet.height / CELL_H) {
            for (col in 0 until sheet.width / CELL_W) {
                val c = cellBounds(sheet, col, row) ?: continue
                b = b?.let { Bounds(min(it.left, c.left), min(it.top, c.top), max(it.right, c.right), max(it.bottom, c.bottom)) } ?: c
            }
        }
        return b ?: Bounds(0, 0, CELL_W, CELL_H)
    }

    private fun cellBounds(sheet: PetSheet, col: Int, row: Int): Bounds? {
        var l = CELL_W; var t = CELL_H; var r = -1; var bt = -1
        val x0 = col * CELL_W
        val y0 = row * CELL_H
        if (x0 + CELL_W > sheet.width || y0 + CELL_H > sheet.height) return null
        for (y in 0 until CELL_H) {
            val base = (y0 + y) * sheet.width + x0
            for (x in 0 until CELL_W) {
                if ((sheet.pixels[base + x] ushr 24) > ALPHA_BOX) {
                    if (x < l) l = x
                    if (x > r) r = x
                    if (y < t) t = y
                    bt = y
                }
            }
        }
        return if (r < 0) null else Bounds(l, t, r + 1, bt + 1)
    }

    /** A frame shrunk to fit [box]: ARGB pixels and their size. */
    class Small(val w: Int, val h: Int, val argb: IntArray)

    fun shrink(sheet: PetSheet, bounds: Bounds, col: Int, row: Int, box: Int): Small {
        val scale = min(box.toDouble() / bounds.width, box.toDouble() / bounds.height).coerceAtMost(1.0)
        val w = max(1, (bounds.width * scale).roundToInt())
        val h = max(1, (bounds.height * scale).roundToInt())
        val out = IntArray(w * h)
        val sx = bounds.width.toDouble() / w
        val sy = bounds.height.toDouble() / h
        val ox = col * CELL_W + bounds.left
        val oy = row * CELL_H + bounds.top
        for (y in 0 until h) {
            val y0 = (y * sy).toInt()
            val y1 = max(y0 + 1, ((y + 1) * sy).toInt())
            for (x in 0 until w) {
                val x0 = (x * sx).toInt()
                val x1 = max(x0 + 1, ((x + 1) * sx).toInt())
                var a = 0L; var r = 0L; var g = 0L; var b = 0L; var n = 0
                for (yy in y0 until min(y1, bounds.height)) {
                    val base = (oy + yy) * sheet.width + ox
                    for (xx in x0 until min(x1, bounds.width)) {
                        val p = sheet.pixels[base + xx]
                        val pa = (p ushr 24) and 0xFF
                        a += pa
                        r += ((p shr 16) and 0xFF) * pa
                        g += ((p shr 8) and 0xFF) * pa
                        b += (p and 0xFF) * pa
                        n++
                    }
                }
                out[y * w + x] = if (a == 0L || n == 0) 0 else {
                    val alpha = (a / n).toInt()
                    (alpha shl 24) or ((r / a).toInt() shl 16) or ((g / a).toInt() shl 8) or (b / a).toInt()
                }
            }
        }
        return Small(w, h, out)
    }

    /** A channel snapped to Pebble's four levels (0, 85, 170, 255), as 0..3. */
    fun level(v: Int): Int = ((v + 42) / 85).coerceIn(0, 3)

    /** Pebble's GColor8 for levels r, g, b: two bits each, opaque. */
    fun gcolor(r: Int, g: Int, b: Int): Int = 0xC0 or (r shl 4) or (g shl 2) or b

    private fun luma(p: Int): Int = (299 * ((p shr 16) and 0xFF) + 587 * ((p shr 8) and 0xFF) + 114 * (p and 0xFF)) / 1000

    /**
     * One animation's frames as palette indices (0 = see-through) and its palette (GColor8).
     *
     * Pebble's reflective screen shows colours paler than a phone does, and snapping each
     * channel on its own turns soft colours grey, so colour is lifted first: near-greys become
     * true greys (no coloured specks where shading was averaged) and the rest gain saturation.
     * Each pixel then takes the nearest of Pebble's 64 colours by a perceptual distance. Black
     * stays black, except on the pet's outer edge, where it draws dark grey so the shape still
     * shows on the black screen.
     */
    fun quantise(frames: List<Small>, colours: Int, color: Boolean): Pair<IntArray, List<IntArray>> {
        if (!color) return blackAndWhite(frames)
        val snapped = frames.map { f ->
            fun solid(x: Int, y: Int) = x in 0 until f.w && y in 0 until f.h && (f.argb[y * f.w + x] ushr 24) >= ALPHA_SOLID
            IntArray(f.argb.size) { i ->
                val x = i % f.w
                val y = i / f.w
                if (!solid(x, y)) -1 else {
                    val c = nearest(lift(f.argb[i]))
                    val edge = !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1))
                    if (c == BLACK && edge) DARK_GREY else c
                }
            }
        }
        val counts = HashMap<Int, Int>()
        snapped.forEach { f -> f.forEach { if (it >= 0) counts.merge(it, 1, Int::plus) } }
        val kept = counts.entries.sortedWith(compareByDescending<Map.Entry<Int, Int>> { it.value }.thenBy { it.key })
            .take(colours).map { it.key }
        val palette = intArrayOf(0) + kept.toIntArray()
        val index = HashMap<Int, Int>()
        counts.keys.forEach { c -> index[c] = 1 + kept.indices.minBy { distance(rgbOf(c), rgbOf(kept[it])) } }
        val out = snapped.map { f -> IntArray(f.size) { i -> if (f[i] < 0) 0 else index.getValue(f[i]) } }
        return palette to out
    }

    private val BLACK = gcolor(0, 0, 0)
    private val DARK_GREY = gcolor(1, 1, 1)
    private const val GREY_BELOW = 0.18f
    private const val SATURATE = 1.5f

    /** [p] as RGB with near-greys made grey and other colours more saturated. */
    fun lift(p: Int): Int {
        val r = (p shr 16) and 0xFF
        val g = (p shr 8) and 0xFF
        val b = p and 0xFF
        val hi = max(r, max(g, b))
        val lo = min(r, min(g, b))
        if (hi == 0) return 0
        val sat = (hi - lo).toFloat() / hi
        val newSat = if (sat < GREY_BELOW) 0f else min(1f, sat * SATURATE)
        // Keep hue and brightness (lighter reads paler on Pebble): each channel keeps its place
        // between the brightest and grey.
        fun ch(v: Int): Int = if (hi == lo) hi else (hi - (hi - v).toFloat() / (hi - lo) * newSat * hi).roundToInt().coerceIn(0, 255)
        return (ch(r) shl 16) or (ch(g) shl 8) or ch(b)
    }

    private val PEBBLE = IntArray(64) { c -> ((c shr 4) * 85 shl 16) or (((c shr 2) and 3) * 85 shl 8) or ((c and 3) * 85) }

    private fun rgbOf(gcolor: Int): Int = PEBBLE[gcolor and 0x3F]

    /** The nearest of Pebble's 64 colours to RGB [p], as GColor8. */
    fun nearest(p: Int): Int = 0xC0 or PEBBLE.indices.minBy { distance(p, PEBBLE[it]) }

    /** "Redmean" colour distance between two RGB values: cheap, and close to how eyes judge it. */
    private fun distance(a: Int, b: Int): Int {
        val ar = (a shr 16) and 0xFF
        val br = (b shr 16) and 0xFF
        val rm = (ar + br) / 2
        val dr = ar - br
        val dg = ((a shr 8) and 0xFF) - ((b shr 8) and 0xFF)
        val db = (a and 0xFF) - (b and 0xFF)
        return (((512 + rm) * dr * dr) shr 8) + 4 * dg * dg + (((767 - rm) * db * db) shr 8)
    }

    /** White outline and light parts, the darkest quarter black (never above mid-dark). */
    private fun blackAndWhite(frames: List<Small>): Pair<IntArray, List<IntArray>> {
        val black = 1
        val white = 2
        val out = frames.map { f ->
            fun solid(x: Int, y: Int) = x in 0 until f.w && y in 0 until f.h && (f.argb[y * f.w + x] ushr 24) >= ALPHA_SOLID
            val lumas = f.argb.filter { (it ushr 24) >= ALPHA_SOLID }.map(::luma).sorted()
            val threshold = min(lumas.getOrElse(lumas.size / 4) { 0 }, 110)
            IntArray(f.argb.size) { i ->
                val x = i % f.w
                val y = i / f.w
                if (!solid(x, y)) 0 else {
                    val edge = !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1))
                    if (edge || luma(f.argb[i]) > threshold) white else black
                }
            }
        }
        return intArrayOf(0, 0xC0, 0xFF) to out
    }

    /** Runs of 1 to 16 pixels of one colour: (run - 1) << 4 | colour. */
    fun runLength(indices: IntArray): ByteArray {
        val out = ByteArrayOutputStream(indices.size / 4)
        var i = 0
        while (i < indices.size) {
            val c = indices[i]
            var j = i + 1
            while (j < indices.size && indices[j] == c && j - i < 16) j++
            out.write(((j - i - 1) shl 4) or (c and 0x0F))
            i = j
        }
        return out.toByteArray()
    }

    private fun encode(sheet: PetSheet, bounds: Bounds, row: Int, cells: List<Int>, box: Int, colours: Int, color: Boolean): ByteArray {
        val small = cells.map { shrink(sheet, bounds, it, row, box) }
        val (palette, indexed) = quantise(small, colours, color)
        val coded = indexed.map(::runLength)
        val out = ByteArrayOutputStream()
        out.write(VERSION)
        out.write(small[0].w)
        out.write(small[0].h)
        out.write(coded.size)
        out.write(palette.size)
        palette.forEach { out.write(it) }
        var offset = 0
        coded.forEach {
            out.write(offset and 0xFF)
            out.write((offset shr 8) and 0xFF)
            offset += it.size
        }
        coded.forEach { out.write(it) }
        return out.toByteArray()
    }
}
