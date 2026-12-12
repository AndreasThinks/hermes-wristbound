package dev.wristbound.companion.pet

/**
 * What the pet is doing: Hermes' seven pet animations (agent/pet/constants.py `PetState`), by
 * the number the watch uses (watch/src/c/protocol.h).
 */
enum class PetState(val code: Int, val hermes: String, val rowNames: List<String>) {
    IDLE(0, "idle", listOf("idle")),
    RUN(1, "run", listOf("running", "run")),
    REVIEW(2, "review", listOf("review")),
    WAITING(3, "waiting", listOf("waiting")),
    WAVE(4, "wave", listOf("waving", "wave")),
    JUMP(5, "jump", listOf("jumping", "jump")),
    FAILED(6, "failed", listOf("failed"));

    companion object {
        fun fromCode(code: Int?): PetState? = entries.firstOrNull { it.code == code }
    }
}

/**
 * How a watch draws the pet, from its HELLO: frames [box] pixels square at most (drawn doubled),
 * [bits] per pixel (4: up to 15 colours, 1: black and white), and animations of at most
 * [maxBytes].
 */
data class PetDisplay(val box: Int, val bits: Int, val maxBytes: Int) {
    val color: Boolean get() = bits > 1
}

/**
 * A pet sprite sheet, decoded: [pixels] are ARGB, row by row. Hermes' sheets are a grid of
 * 192 x 208 cells, one row per animation ([stateRows] names them, top to bottom).
 */
class PetSheet(
    val width: Int,
    val height: Int,
    val pixels: IntArray,
    val stateRows: List<String> = emptyList(),
    /** Frames in each row that are really drawn, by row name, when Hermes said. */
    val framesByRow: Map<String, Int> = emptyMap(),
) {
    init {
        require(pixels.size == width * height) { "pixels do not match the size" }
    }
}
