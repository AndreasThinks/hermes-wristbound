package dev.wristbound.companion.pet

/**
 * What the pet should be doing, worked out from what the phone already sees, the way Hermes'
 * own apps do it (agent/pet/state.py): Hermes sends no pet state of its own.
 *
 * Turns started from the watch are followed exactly (thinking, a tool, a question for you, the
 * reply, a failure). Work elsewhere (Telegram, cron, the desktop) is only seen as "something in
 * Hermes changed", so the pet runs for a short while after each change, and waves when the
 * check that follows finds a new reply.
 *
 * Priority, highest first, as in Hermes: failed, jump, wave, waiting, run (a tool), review
 * (thinking), run (busy elsewhere), idle. A reply, a finish or a failure shows for a few
 * seconds and then gives way.
 */
class PetMood(private val now: () -> Long = System::currentTimeMillis) {
    enum class Phase { THINKING, TOOL }

    private val turns = HashMap<String, Phase>()
    private var waiting = false
    private var flash: PetState? = null
    private var flashUntil = 0L
    private var busyUntil = 0L

    @Synchronized
    fun turn(key: String, phase: Phase) {
        turns[key] = phase
    }

    /** A turn of ours ended: [failed] shows the failure, otherwise the reply. */
    @Synchronized
    fun turnEnded(key: String, failed: Boolean, replied: Boolean) {
        turns.remove(key)
        when {
            failed -> flash(PetState.FAILED, FAILED_MS)
            replied -> flash(PetState.WAVE, WAVE_MS)
        }
    }

    /** Hermes is waiting on an answer from you (an approval), or no longer is. */
    @Synchronized
    fun waiting(open: Boolean) {
        waiting = open
    }

    /** Something changed in Hermes that this phone did not start. */
    @Synchronized
    fun busyElsewhere() {
        busyUntil = now() + BUSY_MS
    }

    /** A reply arrived from elsewhere; [finished] when it reports requested work done. */
    @Synchronized
    fun replied(finished: Boolean) {
        busyUntil = 0L
        if (finished) flash(PetState.JUMP, JUMP_MS) else flash(PetState.WAVE, WAVE_MS)
    }

    private fun flash(state: PetState, ms: Long) {
        val current = flash?.takeIf { now() < flashUntil }
        // A failure outranks a wave arriving just after it, as in Hermes.
        if (current != null && rank(current) < rank(state)) return
        flash = state
        flashUntil = now() + ms
    }

    private fun rank(s: PetState) = when (s) {
        PetState.FAILED -> 0
        PetState.JUMP -> 1
        PetState.WAVE -> 2
        else -> 3
    }

    @Synchronized
    fun state(): PetState {
        val t = now()
        flash?.let { if (t < flashUntil) return it }
        return when {
            waiting -> PetState.WAITING
            turns.containsValue(Phase.TOOL) -> PetState.RUN
            turns.containsValue(Phase.THINKING) -> PetState.REVIEW
            t < busyUntil -> PetState.RUN
            else -> PetState.IDLE
        }
    }

    /** When [state] next changes by itself (a flash or a spell of work elsewhere ends), if ever. */
    @Synchronized
    fun nextChangeAt(): Long? {
        val t = now()
        return listOf(flashUntil, busyUntil).filter { it > t }.minOrNull()
    }

    companion object {
        const val WAVE_MS = 4_000L
        const val JUMP_MS = 4_000L
        const val FAILED_MS = 6_000L
        /** Hermes reports a change at most every 2 s while a turn runs; a pause longer than this means it stopped. */
        const val BUSY_MS = 20_000L
    }
}
