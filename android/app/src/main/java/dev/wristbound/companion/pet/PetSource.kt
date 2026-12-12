package dev.wristbound.companion.pet

import android.util.Base64
import android.util.Log
import dev.wristbound.companion.hermes.HermesApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import java.io.File

/**
 * The user's Hermes pet: its sprite sheet from the gateway's `pet.info` (the call the desktop app
 * and the TUI make), kept on disk by revision so it downloads once, and the watch's animations
 * made from it, kept in memory for the watch in use.
 *
 * Hermes sends the sheet only when its revision is new (`knownRevision`), so asking again after
 * a `pet.changed` broadcast, or each time the watchapp opens, costs a small answer.
 */
class PetSource(
    private val dir: File,
    /** Decode a png or webp into a sheet; null if it cannot. */
    private val decode: (ByteArray, List<String>, Map<String, Int>) -> PetSheet?,
) {
    /** The pet as last known: its revision, or none. */
    data class Pet(val revision: String, val slug: String, val sheetFile: File, val stateRows: List<String>, val framesByRow: Map<String, Int>)

    private val mutex = Mutex()
    @Volatile var pet: Pet? = loadSaved()
        private set
    /** Hermes said there is no pet (or the pet display is off), as of the last ask. */
    @Volatile var none = false
        private set

    private var sheet: PetSheet? = null
    private var sheetFor: String? = null
    private val animations = HashMap<Triple<String, PetDisplay, PetState>, ByteArray>()

    /** A short name for the pet's current drawing, which the watch keeps to spot a new one. */
    fun revisionTag(): String = pet?.let { (it.slug + ":" + it.revision).hashCode().toUInt().toString(16) }.orEmpty()

    /**
     * Ask Hermes which pet is active. True when that changed what the watch should show. Errors
     * leave what is known in place.
     */
    suspend fun refresh(api: HermesApi): Boolean = mutex.withLock {
        val before = pet?.revision to none
        val known = pet?.revision
        val answer = try {
            val gateway = api.openGateway()
            try {
                gateway.call("pet.info", buildJsonObject { if (known != null) put("knownRevision", known) }, CALL_TIMEOUT_MS)
            } finally {
                runCatching { gateway.close() }
            }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.d(TAG, "pet.info failed: ${e.message}")
            return@withLock false
        }
        apply(answer)
        (pet?.revision to none) != before
    }

    private suspend fun apply(answer: JsonObject) = withContext(Dispatchers.IO) {
        if (answer.bool("enabled") != true) {
            none = true
            return@withContext
        }
        val revision = answer.str("spritesheetRevision") ?: return@withContext
        val slug = answer.str("slug").orEmpty()
        val rows = (answer["stateRows"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()
        val framesByRow = (answer["framesByRow"] as? JsonObject)?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.intOrNull?.let { k to it } }?.toMap().orEmpty()
        val unchanged = answer.bool("spritesheetUnchanged") == true && pet?.revision == revision
        val file = File(dir, "sheet.bin")
        if (!unchanged) {
            val base64 = answer.str("spritesheetBase64") ?: return@withContext
            val bytes = runCatching { Base64.decode(base64, Base64.DEFAULT) }.getOrNull() ?: return@withContext
            dir.mkdirs()
            file.writeBytes(bytes)
        }
        none = false
        val next = Pet(revision, slug, file, rows.ifEmpty { pet?.stateRows.orEmpty() }, framesByRow.ifEmpty { pet?.framesByRow.orEmpty() })
        if (next != pet) {
            pet = next
            save(next)
            synchronized(animations) { animations.clear() }
            sheet = null
            sheetFor = null
        }
    }

    /** One animation for [display], made once per pet and watch. Null without a pet. */
    suspend fun animation(state: PetState, display: PetDisplay): ByteArray? = mutex.withLock {
        val p = pet?.takeIf { !none } ?: return@withLock null
        val key = Triple(p.revision, display, state)
        synchronized(animations) { animations[key] }?.let { return@withLock it }
        withContext(Dispatchers.Default) {
            val s = sheet?.takeIf { sheetFor == p.revision }
                ?: runCatching { decode(p.sheetFile.readBytes(), p.stateRows, p.framesByRow) }.getOrNull()
                    ?.also { sheet = it; sheetFor = p.revision }
                ?: return@withContext null
            val bounds = PetFrames.bounds(s)
            // Make them all at once: the sheet is large, and the watch will want most of them.
            val made = PetState.entries.associateWith { PetFrames.animation(s, it, display, bounds) }
            synchronized(animations) { made.forEach { (st, blob) -> animations[Triple(p.revision, display, st)] = blob } }
            sheet = null // tens of megabytes decoded; the animations are what is kept
            made[state]
        }
    }

    private fun loadSaved(): Pet? = runCatching {
        val meta = File(dir, "pet.txt").takeIf { it.exists() }?.readLines() ?: return@runCatching null
        val file = File(dir, "sheet.bin").takeIf { it.exists() } ?: return@runCatching null
        Pet(
            revision = meta.getOrNull(0)?.takeIf { it.isNotEmpty() } ?: return@runCatching null,
            slug = meta.getOrElse(1) { "" },
            sheetFile = file,
            stateRows = meta.getOrElse(2) { "" }.split(',').filter { it.isNotEmpty() },
            framesByRow = meta.getOrElse(3) { "" }.split(',').mapNotNull { e ->
                e.split('=').takeIf { it.size == 2 }?.let { (k, v) -> v.toIntOrNull()?.let { k to it } }
            }.toMap(),
        )
    }.getOrNull()

    private fun save(p: Pet) {
        runCatching {
            dir.mkdirs()
            File(dir, "pet.txt").writeText(
                listOf(p.revision, p.slug, p.stateRows.joinToString(","), p.framesByRow.entries.joinToString(",") { "${it.key}=${it.value}" })
                    .joinToString("\n"),
            )
        }
    }

    private fun JsonObject.str(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull
    private fun JsonObject.bool(key: String) = (this[key] as? JsonPrimitive)?.booleanOrNull

    companion object {
        private const val TAG = "PetSource"
        /** The first answer carries the whole sheet (a megabyte or two). */
        private const val CALL_TIMEOUT_MS = 60_000L

        /** Android's decoder: png and webp. */
        fun androidDecoder(bytes: ByteArray, rows: List<String>, frames: Map<String, Int>): PetSheet? {
            val bitmap = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
            return try {
                val pixels = IntArray(bitmap.width * bitmap.height)
                bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
                PetSheet(bitmap.width, bitmap.height, pixels, rows, frames)
            } finally {
                bitmap.recycle()
            }
        }
    }
}
