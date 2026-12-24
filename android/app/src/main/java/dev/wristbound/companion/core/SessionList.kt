package dev.wristbound.companion.core

import dev.wristbound.companion.hermes.HermesSession
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicLong

/**
 * The watch's session list. Several things refresh it at once (the watchapp opening, the Sessions
 * screen, a background check), so everything goes through here: one list is sent at a time, never
 * two mixed together, and an answer Hermes gave earlier never replaces a later one.
 *
 * The rows are saved as Hermes gave them, and what the watch shows is worked out by [render] each
 * time, so a saved list still has today's order, unread and working marks.
 */
class SessionList(
    private val load: () -> List<HermesSession>?,
    private val save: (List<HermesSession>) -> Unit,
    private val render: (List<HermesSession>) -> List<WatchSession>,
    private val send: suspend (List<WatchSession>) -> Boolean,
) {
    private val mutex = Mutex()
    private val requests = AtomicLong()
    private var stored = 0L
    /** What the open watchapp last acknowledged; null when that is not known. */
    private var onWatch: List<WatchSession>? = null

    /** Take a number before asking Hermes, and hand it to [store] with the answer. */
    fun request(): Long = requests.incrementAndGet()

    /** Save Hermes' answer to [request], unless a later request has been answered already. */
    suspend fun store(request: Long, rows: List<HermesSession>) = mutex.withLock {
        if (request <= stored) return@withLock
        stored = request
        save(rows)
    }

    suspend fun hasSaved(): Boolean = mutex.withLock { load() != null }

    /** Send the saved list if the watch does not show it already, or in any case with [force]. */
    suspend fun push(force: Boolean = false) = mutex.withLock {
        val saved = load()
        if (saved != null || force) sendLocked(render(saved.orEmpty()), force)
    }

    /** Show no sessions, without touching the saved list (signed out). */
    suspend fun pushEmpty() = mutex.withLock { sendLocked(emptyList(), force = true) }

    private suspend fun sendLocked(list: List<WatchSession>, force: Boolean) {
        if (!force && list == onWatch) return
        onWatch = null
        if (send(list)) onWatch = list
    }
}
