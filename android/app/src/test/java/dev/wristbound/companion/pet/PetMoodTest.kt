package dev.wristbound.companion.pet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PetMoodTest {
    private var clock = 1_000_000L
    private val mood = PetMood { clock }

    @Test
    fun followsATurnFromTheWatch() {
        assertEquals(PetState.IDLE, mood.state())
        mood.turn("t", PetMood.Phase.THINKING)
        assertEquals(PetState.REVIEW, mood.state())
        mood.turn("t", PetMood.Phase.TOOL)
        assertEquals(PetState.RUN, mood.state())
        mood.waiting(true)
        assertEquals("a question for you outranks the tool", PetState.WAITING, mood.state())
        mood.waiting(false)
        mood.turnEnded("t", failed = false, replied = true)
        assertEquals(PetState.WAVE, mood.state())
        assertEquals(clock + PetMood.WAVE_MS, mood.nextChangeAt())
        clock += PetMood.WAVE_MS
        assertEquals(PetState.IDLE, mood.state())
        assertNull(mood.nextChangeAt())
    }

    @Test
    fun aFailureIsNotHiddenByAWave() {
        mood.turnEnded("t", failed = true, replied = false)
        mood.replied(finished = false)
        assertEquals(PetState.FAILED, mood.state())
        clock += PetMood.FAILED_MS
        assertEquals(PetState.IDLE, mood.state())
    }

    @Test
    fun workElsewhereRunsForAWhile() {
        mood.busyElsewhere()
        assertEquals(PetState.RUN, mood.state())
        clock += PetMood.BUSY_MS - 1
        assertEquals(PetState.RUN, mood.state())
        clock += 1
        assertEquals(PetState.IDLE, mood.state())
        mood.busyElsewhere()
        mood.replied(finished = true)
        assertEquals(PetState.JUMP, mood.state())
        clock += PetMood.JUMP_MS
        assertEquals("the reply ended the busy spell", PetState.IDLE, mood.state())
    }

    @Test
    fun ourTurnOutranksWorkElsewhere() {
        mood.busyElsewhere()
        mood.turn("t", PetMood.Phase.THINKING)
        assertEquals(PetState.REVIEW, mood.state())
    }
}
