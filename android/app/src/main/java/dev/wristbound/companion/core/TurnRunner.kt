package dev.wristbound.companion.core

import dev.wristbound.companion.hermes.Gateway
import dev.wristbound.companion.hermes.GatewayEvent
import dev.wristbound.companion.hermes.GatewayRpcException
import dev.wristbound.companion.hermes.HermesApi
import dev.wristbound.companion.hermes.HermesHttpException
import dev.wristbound.companion.hermes.params
import dev.wristbound.companion.pebble.Protocol
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import java.io.IOException

sealed class TurnOutcome {
    data class Completed(val content: String) : TurnOutcome()
    data class Failed(val detail: String) : TurnOutcome()
    data object Cancelled : TurnOutcome()
    /** Hermes refused to continue this session (it guards some, such as Kanban worker transcripts). */
    data class ReadOnly(val detail: String) : TurnOutcome()
    /** The connection broke after Hermes may have accepted the turn. It was not resent. */
    data class Uncertain(val detail: String) : TurnOutcome()
    data object AuthFailed : TurnOutcome()
}

/**
 * Hermes asking before a step (a dangerous shell command, say). [choices] are Hermes' answer
 * names, `once`, `session`, `always` and `deny`, in the order to offer them.
 */
data class ApprovalRequest(
    val id: String,
    val command: String,
    val description: String,
    val choices: List<String>,
) {
    /**
     * The answers offered away from the desktop: on the watch and in the phone notification,
     * which the Pebble mirrors and a locked phone shows. Only a one-off yes or a no: allowing a
     * command for the whole session, or for good, is a decision for a screen and a keyboard.
     */
    val wristChoices: List<String> get() = choices.filter { it in WRIST_CHOICES }.ifEmpty { listOf("deny") }

    companion object {
        val WRIST_CHOICES = setOf("once", "deny")
    }
}

/**
 * Runs one user turn through the Hermes gateway socket, the way the desktop app does:
 * `session.resume` attaches to the stored session (whichever surface started it, Telegram
 * included), `prompt.submit` sends the text, and events stream until `message.complete`.
 *
 * The one rule that matters: a turn is submitted at most once. Once `prompt.submit` has left
 * the phone, a broken socket is only ever followed by observing (re-attaching to the live
 * session, or reading the transcript); the prompt is never sent again.
 */
class TurnRunner(
    private val api: HermesApi,
    private val recoverIntervalMs: Long = 5_000,
    private val recoverTimeoutMs: Long = 15 * 60_000,
    private val turnTimeoutMs: Long = 30 * 60_000,
) {
    /**
     * Send [text] into [sessionId], or into a new session when it is null; [onCreated] then
     * receives the new session's id before the prompt is sent.
     */
    suspend fun run(
        sessionId: String?,
        text: String,
        onProgress: suspend (Protocol.Submit, String) -> Unit,
        onTool: suspend (String) -> Unit = {},
        onCreated: suspend (String) -> Unit = {},
        onDelta: suspend (String?) -> Unit = {},
        onApproval: suspend (ApprovalRequest, answer: (String) -> Boolean) -> Unit = { _, _ -> },
        onApprovalClosed: suspend (String) -> Unit = {},
    ): TurnOutcome {
        val events = Listeners(onProgress, onTool, onDelta, onApproval, onApprovalClosed)
        onProgress(Protocol.Submit.QUEUED, "Sending to Hermes")
        val gateway = try {
            api.openGateway()
        } catch (e: HermesHttpException) {
            return if (e.isAuth) TurnOutcome.AuthFailed else TurnOutcome.Failed(e.message.orEmpty().take(60))
        } catch (e: IOException) {
            return TurnOutcome.Failed("Hermes unreachable")
        }

        var stored = sessionId
        var submitted = false
        // Evidence for recovery: the transcript's last row before this prompt, so only rows
        // written after it can count, and the row id Hermes acks for this prompt, if it does.
        var boundary: Long? = null
        var userRow: Long? = null
        try {
            advertise(gateway)
            val runtime = if (sessionId != null) {
                val resumed = gateway.call(
                    "session.resume",
                    params("session_id" to sessionId, "omit_messages" to true),
                    RESUME_TIMEOUT_MS,
                )
                val runtime = resumed.string("session_id") ?: return TurnOutcome.Failed("Hermes did not open the session")
                boundary = lastRowId(sessionId)
                runtime
            } else {
                val created = gateway.call("session.create", params("source" to NEW_SESSION_SOURCE))
                stored = created.string("stored_session_id")
                stored?.let { onCreated(it) }
                boundary = 0L // a new session: every row in it is from this turn
                created.string("session_id") ?: return TurnOutcome.Failed("Hermes did not create a session")
            }
            // queued=true: if a turn is already running here, wait behind it instead of
            // redirecting it, which is Hermes' default for a busy session.
            val submitParams = buildList<Pair<String, Any?>> {
                add("session_id" to runtime)
                add("text" to text)
                add("queued" to true)
                if (gateway.sessionAuthority) add("submission_id" to java.util.UUID.randomUUID().toString())
            }.let { params(*it.toTypedArray()) }
            val ack = gateway.call(
                "prompt.submit",
                submitParams,
                SUBMIT_TIMEOUT_MS,
                onSent = { submitted = true },
            )
            userRow = ack.string("user_row_id")?.toLongOrNull()
            val admissionStatus = ack.string("status")
            if (admissionStatus !in CANONICAL_ADMISSION_STATUSES) {
                // The request has left the phone. An unrecognised receipt cannot justify a resend.
                return TurnOutcome.Uncertain("Hermes accepted the prompt but returned an unknown admission status; check before resending")
            }
            if (admissionStatus == "unknown" || admissionStatus == "terminal") {
                // A terminal receipt can represent success, cancellation, rejection or interruption;
                // this receipt alone cannot safely resolve the user-visible outcome.
                return TurnOutcome.Uncertain("Hermes accepted the prompt but its outcome is not confirmed; check before resending")
            }
            val queued = admissionStatus == "queued"
            onProgress(Protocol.Submit.WORKING, if (queued) "Queued behind a running turn" else "Hermes is working")
            return listen(gateway, runtime, awaitStart = queued, events)
                ?: TurnOutcome.Uncertain("Still running; check later")
        } catch (e: GatewayRpcException) {
            // An error answer means Hermes did not start anything for that call.
            return rpcFailure(e)
        } catch (e: HermesHttpException) {
            if (!submitted) return if (e.isAuth) TurnOutcome.AuthFailed else TurnOutcome.Failed(e.message.orEmpty().take(60))
        } catch (e: IOException) {
            if (!submitted) return TurnOutcome.Failed("Connection lost; not sent")
        } finally {
            gateway.close()
        }
        val target = stored ?: return TurnOutcome.Uncertain("Connection lost; not resent")
        return recover(target, Asked(text, boundary, userRow), events)
    }

    /** The newest transcript row id in [sessionId], or null if it cannot be read. */
    private suspend fun lastRowId(sessionId: String): Long? = try {
        api.recentMessages(sessionId, 1).mapNotNull { it.rowId }.maxOrNull() ?: 0L
    } catch (e: IOException) {
        null
    }

    /**
     * Follow [runtime]'s events until the turn ends. Returns null on timeout and throws
     * [IOException] if the socket ends first. With [awaitStart], a completion seen before
     * this turn's `message.start` belongs to the turn it queued behind.
     */
    private suspend fun listen(
        gateway: Gateway,
        runtime: String,
        awaitStart: Boolean,
        events: Listeners,
    ): TurnOutcome? = withTimeoutOrNull(turnTimeoutMs) {
        val (onProgress, onTool, onDelta) = events
        var started = !awaitStart
        try {
            for (event in gateway.events) {
                if (event.sessionId != null && event.sessionId != runtime) continue
                val requestId = event.requestId
                if (requestId != null) {
                    request(gateway, requestId, event.type, event.payload, events)
                    continue
                }
                when (event.type) {
                    "message.start" -> {
                        if (!started) onProgress(Protocol.Submit.WORKING, "Hermes is working")
                        started = true
                    }
                    // A null chunk ends one segment of the reply (before tool lines).
                    "message.delta" -> if (started) onDelta(event.payload.string("text"))
                    "tool.start" -> if (started) onTool(event.payload.string("name") ?: "a tool")
                    "message.complete" -> if (started) return@withTimeoutOrNull completion(event)
                    "error" -> return@withTimeoutOrNull TurnOutcome.Failed(event.payload.string("message")?.take(60) ?: "Hermes error")
                    "request.cancel" -> event.payload.string("id")?.let { events.onApprovalClosed(it) }
                }
            }
        } catch (e: IOException) {
            throw e
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            throw IOException(e.message, e)
        }
        throw IOException("Gateway closed")
    }

    /** Say this connection answers Hermes' questions, so an approval reaches it at all. */
    private suspend fun advertise(gateway: Gateway) {
        try {
            gateway.call("client.capabilities", params("server_requests" to true), CAPABILITIES_TIMEOUT_MS)
        } catch (e: GatewayRpcException) {
            // An older Hermes: it never sends requests, so there is nothing to answer.
        }
    }

    /**
     * One question from Hermes. An approval goes to the user; anything else (a clarification,
     * a password) is declined so the desktop can answer it, and the watch says so.
     */
    private suspend fun request(gateway: Gateway, id: String, method: String, params: JsonObject, events: Listeners) {
        if (method == "approval") {
            val offered = (params["choices"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()
            val approval = ApprovalRequest(
                id,
                command = params.string("command").orEmpty(),
                description = params.string("description").orEmpty(),
                choices = APPROVAL_CHOICES.filter { it in offered || it == "deny" },
            )
            events.onProgress(Protocol.Submit.WORKING, "Waiting for your OK")
            events.onApproval(approval) { choice -> gateway.answer(id, params("choice" to choice)) }
        } else {
            gateway.decline(id, Gateway.NOT_SHOWN, "Wristbound cannot answer this; answer it on the desktop")
            events.onProgress(Protocol.Submit.WORKING, "Needs an answer on desktop")
        }
    }

    private fun completion(event: GatewayEvent): TurnOutcome {
        val p = event.payload
        return when (p.string("status")) {
            "interrupted" -> TurnOutcome.Cancelled
            "error" -> TurnOutcome.Failed((p.string("error") ?: p.string("failure_reason") ?: "Hermes could not finish").take(60))
            else -> TurnOutcome.Completed(p.string("text").orEmpty())
        }
    }

    /**
     * The socket broke after the prompt left the phone. Look, never resend: first the
     * transcript, then re-attach to the live session (`session.resume` joins a running turn
     * and streams the rest of it).
     */
    private suspend fun recover(
        sessionId: String,
        asked: Asked,
        events: Listeners,
    ): TurnOutcome {
        events.onProgress(Protocol.Submit.WORKING, "Reconnecting to Hermes")
        var waited = 0L
        while (waited <= recoverTimeoutMs) {
            when (val seen = answerInTranscript(sessionId, asked)) {
                is Seen.Answered -> return TurnOutcome.Completed(seen.text)
                else -> Unit
            }
            try {
                api.openGateway().use { gateway ->
                    advertise(gateway)
                    val resumed = gateway.call(
                        "session.resume",
                        params("session_id" to sessionId, "omit_messages" to true),
                        RESUME_TIMEOUT_MS,
                    )
                    val runtime = resumed.string("session_id")
                    val running = (resumed["running"] as? JsonPrimitive)?.booleanOrNull == true
                    if (runtime != null && running) {
                        // A question asked while the socket was down is still waiting.
                        (resumed["open_requests"] as? JsonArray)?.forEach { open ->
                            val r = open as? JsonObject ?: return@forEach
                            val id = r.string("id") ?: return@forEach
                            request(gateway, id, r.string("method").orEmpty(), r["params"] as? JsonObject ?: JsonObject(emptyMap()), events)
                        }
                        return listen(gateway, runtime, awaitStart = false, events)
                            ?: TurnOutcome.Uncertain("Still running; check later")
                    }
                    // Idle: the turn already ended. The transcript is the authority.
                    return when (val seen = answerInTranscript(sessionId, asked)) {
                        is Seen.Answered -> TurnOutcome.Completed(seen.text)
                        Seen.Asked -> TurnOutcome.Uncertain("Hermes got it but did not answer")
                        Seen.Unknown -> TurnOutcome.Uncertain("Not sure Hermes got it; not resent")
                    }
                }
            } catch (e: GatewayRpcException) {
                return TurnOutcome.Uncertain("Could not check the session; not resent")
            } catch (e: HermesHttpException) {
                if (e.isAuth) return TurnOutcome.Uncertain("Signed out mid-turn; not resent")
            } catch (e: IOException) {
                // Still offline; try again shortly.
            }
            delay(recoverIntervalMs)
            waited += recoverIntervalMs
        }
        return TurnOutcome.Uncertain("Lost Hermes mid-turn; not resent")
    }

    private data class Listeners(
        val onProgress: suspend (Protocol.Submit, String) -> Unit,
        val onTool: suspend (String) -> Unit,
        val onDelta: suspend (String?) -> Unit,
        val onApproval: suspend (ApprovalRequest, (String) -> Boolean) -> Unit,
        val onApprovalClosed: suspend (String) -> Unit,
    )

    /** What was sent, and where in the transcript its row can be. */
    private data class Asked(val text: String, val boundary: Long?, val userRow: Long?)

    private sealed class Seen {
        data class Answered(val text: String) : Seen()
        data object Asked : Seen()
        data object Unknown : Seen()
    }

    /**
     * This prompt's answer, if the transcript shows it. The prompt's row is the one Hermes
     * acked, or else the first user row with the same text written after the pre-submit
     * boundary; an older identical prompt never matches. The answer is the final assistant row
     * between that row and the next user row, so a later turn's answer never matches either.
     * Without a boundary the transcript proves nothing, and only re-attaching can.
     */
    private suspend fun answerInTranscript(sessionId: String, asked: Asked): Seen {
        if (asked.userRow == null && asked.boundary == null) return Seen.Unknown
        val messages = try {
            api.recentMessages(sessionId, TRANSCRIPT_WINDOW)
        } catch (e: IOException) {
            return Seen.Unknown
        }
        val row = messages.indexOfFirst { m ->
            m.role == "user" && when (asked.userRow) {
                null -> (m.rowId ?: return@indexOfFirst false) > asked.boundary!! && m.text.trim() == asked.text.trim()
                else -> m.rowId == asked.userRow
            }
        }
        if (row < 0) return Seen.Unknown
        val next = (row + 1 until messages.size).firstOrNull { messages[it].role == "user" } ?: messages.size
        val answer = messages.subList(row + 1, next).lastOrNull { it.isFinalAssistantText } ?: return Seen.Asked
        return Seen.Answered(answer.text)
    }

    private fun rpcFailure(e: GatewayRpcException): TurnOutcome = when (e.code) {
        4132 -> TurnOutcome.ReadOnly(e.message.orEmpty().ifBlank { "Hermes keeps this session read-only" })
        4007 -> TurnOutcome.Failed("Session not found")
        4009 -> TurnOutcome.Failed("Hermes is busy here")
        4130 -> TurnOutcome.Failed("Session too long to resume")
        else -> TurnOutcome.Failed(e.message.orEmpty().ifBlank { "Hermes error ${e.code}" }.take(60))
    }

    private companion object {
        const val RESUME_TIMEOUT_MS = 60_000L
        /** Hermes acks `prompt.submit` once the turn thread starts; allow for a slow agent build. */
        const val SUBMIT_TIMEOUT_MS = 120_000L
        /** Canonical Hermes admission receipt statuses (gateway contract). */
        val CANONICAL_ADMISSION_STATUSES = setOf("queued", "started", "unknown", "terminal", "streaming")
        const val NEW_SESSION_SOURCE = "gui"
        const val TRANSCRIPT_WINDOW = 40
        const val CAPABILITIES_TIMEOUT_MS = 15_000L
        /** Hermes' approval answers, in the order the watch offers them. */
        val APPROVAL_CHOICES = listOf("once", "session", "always", "deny")

        fun JsonObject.string(key: String): String? = (this[key] as? JsonPrimitive)?.contentOrNull
    }
}
