package dev.wristbound.companion.core

import dev.wristbound.companion.hermes.HermesSession
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Test

class SessionListTest {
    private var saved: List<HermesSession>? = null
    private val sent = mutableListOf<List<String>>()
    private val rows = mutableListOf<String>()
    private var reachable = true
    private val list = SessionList(
        load = { saved },
        save = { saved = it },
        render = { rows -> SessionMapper.visibleSessions(rows, true, emptyMap(), emptySet(), emptySet()) },
        send = { sessions ->
            // Row by row, letting others run in between, as Bluetooth does.
            sessions.forEach { rows += it.id; yield() }
            sent += sessions.map { it.id }
            reachable
        },
    )

    private fun s(id: String, at: Double) = HermesSession(id, source = "cli", title = id, last_active = at)

    @Test
    fun refreshesAtTheSameTimeNeverMixTheirRows() = runBlocking {
        list.store(list.request(), listOf(s("a", 1.0), s("b", 3.0), s("c", 2.0)))
        List(3) { async { list.push(force = true) } }.awaitAll()
        assertEquals(List(3) { listOf("b", "c", "a") }.flatten(), rows)
    }

    @Test
    fun anEarlierAnswerNeverReplacesALaterOne() = runBlocking {
        val slow = list.request()
        val quick = list.request()
        list.store(quick, listOf(s("new", 9.0), s("a", 1.0)))
        list.store(slow, listOf(s("a", 1.0)))
        list.push()
        assertEquals(listOf(listOf("new", "a")), sent)
    }

    @Test
    fun anUnchangedListIsSentOnceUnlessTheWatchAsksOrMissedIt() = runBlocking {
        list.push() // nothing saved: nothing to say
        assertEquals(0, sent.size)
        list.store(list.request(), listOf(s("a", 1.0)))
        list.push()
        list.push()
        assertEquals(1, sent.size)
        list.push(force = true)
        assertEquals(2, sent.size)
        reachable = false
        list.push(force = true)
        list.push()
        assertEquals(4, sent.size)
    }
}
