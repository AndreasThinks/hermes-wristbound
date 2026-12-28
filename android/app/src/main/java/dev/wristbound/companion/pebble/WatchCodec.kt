package dev.wristbound.companion.pebble

import dev.wristbound.companion.core.AudioItem
import dev.wristbound.companion.core.WatchMessage
import dev.wristbound.companion.core.WatchSession
import dev.wristbound.companion.pet.PetDisplay
import dev.wristbound.companion.pet.PetState
import dev.wristbound.companion.pebble.Protocol.Key
import io.rebble.pebblekit2.common.model.PebbleDictionary
import io.rebble.pebblekit2.common.model.PebbleDictionaryItem

/** Commands decoded from watch AppMessages. */
sealed class WatchCommand {
    data class Hello(
        val textBudget: Int,
        val protoVersion: Int,
        val quickLaunch: Int?,
        val sessionId: String?,
        val approvals: Boolean = false,
        /** How this watch draws the pet, or null when it cannot (aplite, or an older watchapp). */
        val pet: PetDisplay? = null,
        val sessionList: Boolean = false,
    ) : WatchCommand()
    data object ListSessions : WatchCommand()
    data class OpenSession(val sessionId: String) : WatchCommand()
    data class Send(val sessionId: String, val text: String) : WatchCommand()
    data class NewSession(val text: String) : WatchCommand()
    data class Play(val sessionId: String, val messageId: String, val speaker: Boolean) : WatchCommand()
    data class Replay(val sessionId: String, val messageId: String, val speaker: Boolean) : WatchCommand()
    data object Pause : WatchCommand()
    data class Resume(val speaker: Boolean) : WatchCommand()
    data object Stop : WatchCommand()
    data object ListAudio : WatchCommand()
    data class OpenReply(val sessionId: String, val messageId: String) : WatchCommand()
    /** Play one reply on the watch's own speaker; [chunkBytes] is the most PCM one message can carry. */
    data class PlayOnWatch(val sessionId: String, val messageId: String, val chunkBytes: Int) : WatchCommand()
    /** The watch has room for [length] more bytes of [messageId]'s PCM, starting at [offset]. */
    data class AudioPull(val messageId: String, val offset: Int, val length: Int) : WatchCommand()
    data class AudioStop(val messageId: String) : WatchCommand()
    /** The user's answer to approval [requestId]: one of [Protocol.APPROVAL_CHOICES]. */
    data class Approve(val sessionId: String, val requestId: String, val choice: String) : WatchCommand()
    /** The watch wants the frames of one pet animation. */
    data class PetPull(val state: PetState) : WatchCommand()
    /** Bring this conversation up in the Hermes app on the phone. */
    data class OpenOnPhone(val sessionId: String) : WatchCommand()
}

/** Pure encoding/decoding between the protocol and PebbleKit dictionaries. */
object WatchCodec {

    fun decode(data: PebbleDictionary): WatchCommand? {
        fun str(key: UInt): String? = (data[key] as? PebbleDictionaryItem.Text)?.value
        fun int(key: UInt): Int? = when (val v = data[key]) {
            is PebbleDictionaryItem.UInt8 -> v.value.toInt()
            is PebbleDictionaryItem.Int8 -> v.value.toInt()
            is PebbleDictionaryItem.UInt16 -> v.value.toInt()
            is PebbleDictionaryItem.Int16 -> v.value.toInt()
            is PebbleDictionaryItem.UInt32 -> v.value.toInt()
            is PebbleDictionaryItem.Int32 -> v.value
            else -> null
        }

        fun speaker() = int(Key.ROUTE) == Protocol.Route.SPEAKER

        return when (int(Key.CMD)) {
            Protocol.Cmd.HELLO -> WatchCommand.Hello(
                textBudget = int(Key.TEXT_BUDGET) ?: Protocol.DEFAULT_TEXT_BUDGET,
                protoVersion = int(Key.PROTO_VERSION) ?: 0,
                quickLaunch = int(Key.STATE)?.takeIf { it in 0 until Protocol.QuickLaunch.COUNT },
                sessionId = str(Key.SESSION_ID)?.takeIf { it.isNotEmpty() },
                approvals = ((int(Key.FLAGS) ?: 0) and Protocol.HelloFlag.APPROVALS) != 0,
                sessionList = ((int(Key.FLAGS) ?: 0) and Protocol.HelloFlag.SESSION_LIST) != 0,
                pet = if (((int(Key.FLAGS) ?: 0) and Protocol.HelloFlag.PET) == 0) null else {
                    val box = int(Key.INDEX) ?: 0
                    val bits = int(Key.TOTAL) ?: 0
                    val max = int(Key.LENGTH) ?: 0
                    if (box in 16..160 && (bits == 1 || bits == 4) && max >= 512) PetDisplay(box, bits, max) else null
                },
            )
            Protocol.Cmd.LIST_SESSIONS -> WatchCommand.ListSessions
            Protocol.Cmd.OPEN_SESSION -> str(Key.SESSION_ID)?.let { WatchCommand.OpenSession(it) }
            Protocol.Cmd.SEND -> {
                val sid = str(Key.SESSION_ID)
                val text = str(Key.TEXT)
                if (sid.isNullOrEmpty() || text.isNullOrBlank()) null else WatchCommand.Send(sid, text)
            }
            Protocol.Cmd.NEW_SESSION -> str(Key.TEXT)?.takeIf { it.isNotBlank() }?.let { WatchCommand.NewSession(it) }
            Protocol.Cmd.PLAY -> {
                val sid = str(Key.SESSION_ID) ?: return null
                val mid = str(Key.MESSAGE_ID) ?: return null
                WatchCommand.Play(sid, mid, speaker())
            }
            Protocol.Cmd.REPLAY -> {
                val sid = str(Key.SESSION_ID) ?: return null
                val mid = str(Key.MESSAGE_ID) ?: return null
                WatchCommand.Replay(sid, mid, speaker())
            }
            Protocol.Cmd.PAUSE -> WatchCommand.Pause
            Protocol.Cmd.RESUME -> WatchCommand.Resume(speaker())
            Protocol.Cmd.STOP -> WatchCommand.Stop
            Protocol.Cmd.LIST_AUDIO -> WatchCommand.ListAudio
            Protocol.Cmd.PLAY_WATCH -> {
                val sid = str(Key.SESSION_ID)?.takeIf { it.isNotEmpty() } ?: return null
                val mid = str(Key.MESSAGE_ID)?.takeIf { it.isNotEmpty() } ?: return null
                WatchCommand.PlayOnWatch(sid, mid, (int(Key.TEXT_BUDGET) ?: 0).coerceIn(256, 8000))
            }
            Protocol.Cmd.AUDIO_PULL -> {
                val mid = str(Key.MESSAGE_ID)?.takeIf { it.isNotEmpty() } ?: return null
                val offset = int(Key.OFFSET)?.takeIf { it >= 0 } ?: return null
                val length = int(Key.LENGTH)?.takeIf { it >= 0 } ?: return null
                WatchCommand.AudioPull(mid, offset, length)
            }
            Protocol.Cmd.AUDIO_STOP -> str(Key.MESSAGE_ID)?.let { WatchCommand.AudioStop(it) }
            Protocol.Cmd.OPEN_ON_PHONE -> str(Key.SESSION_ID)?.takeIf { it.isNotEmpty() }?.let { WatchCommand.OpenOnPhone(it) }
            Protocol.Cmd.APPROVE -> {
                val sid = str(Key.SESSION_ID).orEmpty()
                val rid = str(Key.MESSAGE_ID)?.takeIf { it.isNotEmpty() } ?: return null
                val choice = Protocol.APPROVAL_CHOICES.getOrNull(int(Key.STATE) ?: -1) ?: return null
                WatchCommand.Approve(sid, rid, choice)
            }
            Protocol.Cmd.PET_PULL -> PetState.fromCode(int(Key.STATE))?.let { WatchCommand.PetPull(it) }
            Protocol.Cmd.OPEN_REPLY -> {
                val sid = str(Key.SESSION_ID)?.takeIf { it.isNotEmpty() } ?: return null
                val mid = str(Key.MESSAGE_ID)?.takeIf { it.isNotEmpty() } ?: return null
                WatchCommand.OpenReply(sid, mid)
            }
            else -> null
        }
    }

    fun sessionPage(index: Int, total: Int, session: WatchSession?): PebbleDictionary = buildMap {
        put(Key.TYPE, u8(Protocol.Type.SESSION))
        put(Key.INDEX, u8(index))
        put(Key.TOTAL, u8(total))
        if (session != null) {
            put(Key.SESSION_ID, text(session.id, Protocol.SESSION_ID_BUDGET))
            put(Key.TITLE, text(session.title, Protocol.TITLE_BUDGET))
            put(Key.FLAGS, u8(session.flags))
        }
    }

    /**
     * The whole session list in as few messages as it takes. Each session is flags, id length and
     * title length (one byte each), then the id and the title; none is split across pages.
     */
    fun sessionListPages(sessions: List<WatchSession>): List<PebbleDictionary> {
        val pages = mutableListOf<ByteArray>()
        var page = ByteArray(0)
        for (s in sessions) {
            val id = Text.fit(s.id, Protocol.SESSION_ID_BUDGET).first.toByteArray()
            val title = Text.fit(s.title, Protocol.TITLE_BUDGET).first.toByteArray()
            val row = byteArrayOf(s.flags.toByte(), id.size.toByte(), title.size.toByte()) + id + title
            if (page.size + row.size > Protocol.SESSION_LIST_PAGE) {
                pages += page
                page = ByteArray(0)
            }
            page += row
        }
        if (page.isNotEmpty()) pages += page
        if (pages.isEmpty()) return listOf(mapOf(Key.TYPE to u8(Protocol.Type.SESSION_LIST), Key.INDEX to u8(0), Key.TOTAL to u8(0)))
        return pages.mapIndexed { i, data ->
            mapOf(
                Key.TYPE to u8(Protocol.Type.SESSION_LIST),
                Key.INDEX to u8(i),
                Key.TOTAL to u8(pages.size),
                Key.DATA to PebbleDictionaryItem.Bytes(data),
            )
        }
    }

    fun messagePage(sessionId: String, index: Int, total: Int, message: WatchMessage?, textBudget: Int): PebbleDictionary =
        buildMap {
            put(Key.TYPE, u8(Protocol.Type.MESSAGE))
            put(Key.SESSION_ID, text(sessionId, Protocol.SESSION_ID_BUDGET))
            put(Key.INDEX, u8(index))
            put(Key.TOTAL, u8(total))
            if (message != null) {
                val (body, truncated) = Text.fit(message.text, textBudget)
                put(Key.MESSAGE_ID, text(message.id, Protocol.MESSAGE_ID_BUDGET))
                put(Key.ROLE, u8(message.role))
                put(Key.FLAGS, u8(message.flags or if (truncated) Protocol.MessageFlag.TRUNCATED else 0))
                put(Key.TEXT, PebbleDictionaryItem.Text(body))
            }
        }

    /** One Recent audio row. [item] null with total 0 means an empty list. */
    fun audioPage(index: Int, total: Int, item: AudioItem?, isNew: Boolean): PebbleDictionary = buildMap {
        put(Key.TYPE, u8(Protocol.Type.AUDIO))
        put(Key.INDEX, u8(index))
        put(Key.TOTAL, u8(total))
        if (item != null) {
            var flags = 0
            if (isNew) flags = flags or Protocol.AudioFlag.NEW
            if (item.telegram) flags = flags or Protocol.AudioFlag.TELEGRAM
            put(Key.SESSION_ID, text(item.sessionId, Protocol.SESSION_ID_BUDGET))
            put(Key.MESSAGE_ID, text(item.messageId, Protocol.MESSAGE_ID_BUDGET))
            put(Key.TITLE, text(item.sessionTitle, Protocol.TITLE_BUDGET))
            put(Key.TEXT, text(item.preview, Protocol.PREVIEW_BUDGET))
            put(Key.FLAGS, u8(flags))
            put(Key.TIME, PebbleDictionaryItem.UInt32(item.timestamp.toLong().coerceIn(0, UInt.MAX_VALUE.toLong()).toUInt()))
        }
    }

    /** Announces a watch-speaker clip: [length] bytes of PCM in [format], described by [label]. */
    fun audioStart(messageId: String, length: Int, format: Int, label: String): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.AUDIO_START),
        Key.MESSAGE_ID to text(messageId, Protocol.MESSAGE_ID_BUDGET),
        Key.LENGTH to PebbleDictionaryItem.UInt32(length.toUInt()),
        Key.STATE to u8(format),
        Key.DETAIL to text(label, Protocol.DETAIL_BUDGET),
    )

    /** One chunk of a watch-speaker clip, at byte [offset]. */
    fun audioData(messageId: String, offset: Int, data: ByteArray): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.AUDIO_DATA),
        Key.MESSAGE_ID to text(messageId, Protocol.MESSAGE_ID_BUDGET),
        Key.OFFSET to PebbleDictionaryItem.UInt32(offset.toUInt()),
        Key.DATA to PebbleDictionaryItem.Bytes(data),
    )

    /** Whether headphones are connected to the phone: the watch offers "Play on headphones" only then. */
    fun audioRoute(headphones: Boolean): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.AUDIO_ROUTE),
        Key.STATE to u8(if (headphones) 1 else 0),
    )

    fun status(state: Protocol.Conn, detail: String): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.STATUS),
        Key.STATE to u8(state.code),
        Key.DETAIL to text(detail, Protocol.DETAIL_BUDGET),
    )

    fun reply(sessionId: String, title: String, message: WatchMessage, textBudget: Int): PebbleDictionary {
        val (body, truncated) = Text.fit(message.text, textBudget)
        return mapOf(
            Key.TYPE to u8(Protocol.Type.REPLY),
            Key.SESSION_ID to text(sessionId, Protocol.SESSION_ID_BUDGET),
            Key.MESSAGE_ID to text(message.id, Protocol.MESSAGE_ID_BUDGET),
            Key.TITLE to text(title, Protocol.TITLE_BUDGET),
            Key.TEXT to PebbleDictionaryItem.Text(body),
            Key.FLAGS to u8(message.flags or if (truncated) Protocol.MessageFlag.TRUNCATED else 0),
        )
    }

    /** The reply so far in [sessionId], while Hermes is still writing it. */
    fun stream(sessionId: String, textSoFar: String, textBudget: Int): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.STREAM),
        Key.SESSION_ID to text(sessionId, Protocol.SESSION_ID_BUDGET),
        Key.TEXT to PebbleDictionaryItem.Text(Text.fit(textSoFar, textBudget).first),
    )

    /**
     * Hermes asking before a step, or ([closed]) that question settled. [choices] are Hermes'
     * answer names; the watch always offers Deny.
     */
    fun approval(sessionId: String, requestId: String, title: String, text: String, choices: List<String>, closed: Boolean, textBudget: Int): PebbleDictionary {
        var bits = 0
        choices.forEach { c -> Protocol.APPROVAL_CHOICES.indexOf(c).takeIf { it >= 0 }?.let { bits = bits or (1 shl it) } }
        return mapOf(
            Key.TYPE to u8(Protocol.Type.APPROVAL),
            Key.SESSION_ID to text(sessionId, Protocol.SESSION_ID_BUDGET),
            Key.MESSAGE_ID to text(requestId, Protocol.MESSAGE_ID_BUDGET),
            Key.TITLE to text(title, Protocol.TITLE_BUDGET),
            Key.TEXT to PebbleDictionaryItem.Text(Text.fit(text, minOf(textBudget, APPROVAL_TEXT_BUDGET)).first),
            Key.FLAGS to u8(bits),
            Key.STATE to u8(if (closed) 1 else 0),
        )
    }

    /** Watch settings that live in the companion app. */
    fun config(quickLaunch: Int, petHome: Boolean = false, openOnPhone: Boolean = false): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.CONFIG),
        Key.STATE to u8(quickLaunch.coerceIn(0, Protocol.QuickLaunch.COUNT - 1)),
        Key.FLAGS to u8((if (petHome) Protocol.ConfigFlag.PET_HOME else 0) or (if (openOnPhone) Protocol.ConfigFlag.OPEN_ON_PHONE else 0)),
    )

    /** What the pet is doing; [revision] names the sprite, so the watch drops frames of another. */
    fun pet(state: PetState, available: Boolean, revision: String): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.PET),
        Key.STATE to u8(state.code),
        Key.FLAGS to u8(if (available) Protocol.PetFlag.AVAILABLE else 0),
        Key.TITLE to text(revision, PET_REVISION_BUDGET),
    )

    /** One animation for the watch, cut into pieces of at most [chunk] bytes. */
    fun petData(state: PetState, blob: ByteArray, chunk: Int): List<PebbleDictionary> {
        val size = chunk.coerceAtLeast(64)
        return (blob.indices step size).map { offset ->
            mapOf(
                Key.TYPE to u8(Protocol.Type.PET_DATA),
                Key.INDEX to u8(state.code),
                Key.OFFSET to PebbleDictionaryItem.UInt32(offset.toUInt()),
                Key.TOTAL to PebbleDictionaryItem.UInt32(blob.size.toUInt()),
                Key.DATA to PebbleDictionaryItem.Bytes(blob.copyOfRange(offset, minOf(blob.size, offset + size))),
            )
        }
    }

    /** The watch keeps the revision in 24 bytes (watch/src/c/pet.c). */
    const val PET_REVISION_BUDGET = 23

    fun playback(messageId: String?, state: Protocol.Playback, detail: String): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.PLAYBACK),
        Key.MESSAGE_ID to text(messageId.orEmpty(), Protocol.MESSAGE_ID_BUDGET),
        Key.STATE to u8(state.code),
        Key.DETAIL to text(detail, Protocol.DETAIL_BUDGET),
    )

    fun submit(sessionId: String?, state: Protocol.Submit, detail: String): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.SUBMIT),
        Key.SESSION_ID to text(sessionId.orEmpty(), Protocol.SESSION_ID_BUDGET),
        Key.STATE to u8(state.code),
        Key.DETAIL to text(detail, Protocol.DETAIL_BUDGET),
    )

    fun sessionOpened(session: WatchSession): PebbleDictionary = mapOf(
        Key.TYPE to u8(Protocol.Type.SESSION_OPENED),
        Key.SESSION_ID to text(session.id, Protocol.SESSION_ID_BUDGET),
        Key.TITLE to text(session.title, Protocol.TITLE_BUDGET),
        Key.FLAGS to u8(session.flags),
    )

    /** The approval card shows about this much (watch/src/c/approval.c TEXT_CAP). */
    private const val APPROVAL_TEXT_BUDGET = 480

    private fun u8(v: Int) = PebbleDictionaryItem.UInt8(v.coerceIn(0, 255).toUByte())

    private fun text(v: String, budget: Int) = PebbleDictionaryItem.Text(Text.fit(v, budget).first)
}
