package dev.wristbound.companion.pebble

import java.util.UUID

/**
 * Watch <-> phone AppMessage protocol. Mirrors watch/src/c/protocol.h; see docs/PROTOCOL.md.
 *
 * Message keys are assigned by the Pebble SDK from the order of `messageKeys` in
 * watch/package.json, starting at 10000. Reordering that list is a protocol break.
 */
object Protocol {
    val WATCHAPP_UUID: UUID = UUID.fromString("094c587f-8bd7-4377-aa6b-ff55eb724b27")
    /** The Little world watch face (watchface/): same keys, a few of the same messages, plus FACE. */
    val FACE_UUID: UUID = UUID.fromString("5be1235e-41d9-40e2-8697-d5f9b32c4f34")
    const val VERSION = 6

    object Key {
        const val CMD = 10000u
        const val TYPE = 10001u
        const val PROTO_VERSION = 10002u
        const val TEXT_BUDGET = 10003u
        const val SESSION_ID = 10004u
        const val TITLE = 10005u
        const val FLAGS = 10006u
        const val INDEX = 10007u
        const val TOTAL = 10008u
        const val MESSAGE_ID = 10009u
        const val ROLE = 10010u
        const val TEXT = 10011u
        const val STATE = 10012u
        const val DETAIL = 10013u
        /** Unused since v5 (the phone owns the Telegram filter); the key keeps its slot. */
        const val FILTER = 10014u
        const val ROUTE = 10015u
        const val TIME = 10016u
        const val DATA = 10017u
        const val OFFSET = 10018u
        const val LENGTH = 10019u
    }

    object Cmd {
        const val HELLO = 1
        const val LIST_SESSIONS = 2
        const val OPEN_SESSION = 3
        const val SEND = 4
        const val NEW_SESSION = 5
        const val PLAY = 6
        const val PAUSE = 7
        const val RESUME = 8
        const val REPLAY = 9
        const val STOP = 10
        const val LIST_AUDIO = 11
        const val OPEN_REPLY = 12
        const val PLAY_WATCH = 13
        const val AUDIO_PULL = 14
        const val AUDIO_STOP = 15
        const val APPROVE = 16
        /** STATE = the pet animation the watch wants frames for. */
        const val PET_PULL = 17
    }

    object Type {
        const val SESSION = 1
        const val MESSAGE = 2
        const val STATUS = 3
        const val REPLY = 4
        const val PLAYBACK = 5
        const val SUBMIT = 6
        const val SESSION_OPENED = 7
        const val AUDIO = 8
        const val AUDIO_START = 9
        const val AUDIO_DATA = 10
        const val AUDIO_ROUTE = 11
        /** The reply so far while Hermes writes it, for the open conversation. */
        const val STREAM = 12
        /** Watch settings kept in the companion app: STATE = Quick launch. */
        const val CONFIG = 13
        /** Hermes asks before a step: SessionId, MessageId (request), Title, Text, Flags (choices), State (0 open, 1 closed). */
        const val APPROVAL = 14
        /** What the pet is doing: STATE (PetState), FLAGS (PetFlag), TITLE (sprite revision). */
        const val PET = 15
        /** One piece of a pet animation: INDEX (PetState), OFFSET, TOTAL (animation bytes), DATA. */
        const val PET_DATA = 16
        /** Watch face only: STATE (unread chats), FLAGS ([FaceFlag]), TITLE (session), TEXT (the news). */
        const val FACE = 17
    }

    /** FACE Flags. */
    object FaceFlag {
        /** TEXT is a question Hermes is waiting on. */
        const val APPROVAL = 1
        /** The reply carries Hermes audio. */
        const val AUDIO = 2
        /** A turn failed; TEXT says how. */
        const val FAILED = 4
        /** It just happened: the face delivers it as a letter. Absent from the snapshot after HELLO. */
        const val FRESH = 8
    }

    /** The face keeps this much of a FACE message's text (watchface/src/c/face.h NEWS_TEXT). */
    const val FACE_TEXT_BUDGET = 160

    /** HELLO Flags: what the watchapp can do. */
    object HelloFlag {
        /** It shows approval requests and answers them (not aplite: no room). */
        const val APPROVALS = 1
        /** It can show the pet home screen; INDEX, TOTAL and LENGTH then say how to draw for it. */
        const val PET = 2
    }

    /** CONFIG Flags. */
    object ConfigFlag {
        /** Home is the pet, when Hermes has one. */
        const val PET_HOME = 1
    }

    /** PET Flags. */
    object PetFlag {
        /** Hermes has a pet and the phone can draw it. */
        const val AVAILABLE = 1
    }

    /** Hermes' approval answers, by the number the watch uses; an APPROVAL's Flags offer them as bits. */
    val APPROVAL_CHOICES = listOf("once", "session", "always", "deny")

    /** What the watchapp opens on (watch/src/c/model.h QuickLaunch). */
    object QuickLaunch {
        const val HOME = 0
        const val DICTATE = 1
        const val RECENT_AUDIO = 2
        const val PLAY_LATEST = 3
        const val LAST_SESSION = 4
        const val COUNT = 5
    }

    enum class Conn(val code: Int) { OK(0), OFFLINE(1), STALE(2), NOT_CONFIGURED(3), AUTH_ERROR(4), ERROR(5) }

    enum class Playback(val code: Int) { IDLE(0), PLAYING(1), PAUSED(2), NEEDS_SPEAKER(3), ERROR(4), DONE(5) }

    enum class Submit(val code: Int) {
        NONE(0), QUEUED(1), WORKING(2), COMPLETED(3), FAILED(4), UNCERTAIN(5), READ_ONLY(6), CANCELLED(7)
    }

    /** Where the watch asked for a reply to play. */
    object Route {
        /** Headphones only: refuse rather than switch to the phone's speaker. */
        const val HEADPHONES = 0
        /** The phone's own speaker, even while headphones are connected. */
        const val SPEAKER = 1
    }

    object Role {
        const val USER = 0
        const val ASSISTANT = 1
        const val TOOL = 2
        const val SYSTEM = 3

        fun fromHermes(role: String?): Int = when (role) {
            "user" -> USER
            "assistant" -> ASSISTANT
            "tool" -> TOOL
            else -> SYSTEM
        }
    }

    object SessionFlag {
        const val UNREAD = 1
        const val TELEGRAM = 2
        const val READ_ONLY = 4
        const val ACTIVE = 8
    }

    object MessageFlag {
        const val TRUNCATED = 1
        const val HAS_AUDIO = 2
        const val PENDING = 4
        /** A REPLY the watch asked for (OPEN_REPLY): show it quietly, it is not a new alert. */
        const val REQUESTED = 8
        /** A REPLY the user asked to open ("Open in Wristbound"): open its conversation at once. */
        const val OPEN = 16
    }

    /** Watch speaker PCM formats (the SDK's SpeakerPcmFormat). */
    object PcmFormat {
        const val PCM_8KHZ_8BIT = 0
    }

    object AudioFlag {
        const val NEW = 1
        const val TELEGRAM = 2
    }

    /** Default text budget if the watch never said HELLO (matches the aplite budget). */
    const val DEFAULT_TEXT_BUDGET = 320
    const val TITLE_BUDGET = 47
    const val DETAIL_BUDGET = 63
    const val SESSION_ID_BUDGET = 71
    const val MESSAGE_ID_BUDGET = 39
    const val MAX_SESSIONS = 20
    const val MAX_MESSAGES = 12
    /** Recent audio items sent to the watch; aplite keeps fewer (watch/src/c/model.h). */
    const val MAX_AUDIO = 15
    const val PREVIEW_BUDGET = 63
}
