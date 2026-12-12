package dev.wristbound.companion.pet

import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import javax.imageio.ImageIO

/**
 * Not a check: writes the watch animations for a real sprite sheet, for the emulator
 * (watch/tools/fake_phone.py pet=DIR). Runs only with PET_SHEET (a png) and PET_OUT set.
 */
class PetExportTest {
    @Test
    fun export() {
        val sheetPath = System.getenv("PET_SHEET")
        val out = System.getenv("PET_OUT")
        assumeTrue(sheetPath != null && out != null)
        val image = ImageIO.read(File(sheetPath!!))
        val pixels = image.getRGB(0, 0, image.width, image.height, null, 0, image.width)
        val sheet = PetSheet(image.width, image.height, pixels)
        val bounds = PetFrames.bounds(sheet)
        for (display in listOf(PetDisplay(63, 4, 6000), PetDisplay(63, 1, 6000), PetDisplay(90, 4, 16000), PetDisplay(84, 4, 16000),
            // The Little world watch face (watchface/src/c/pet.c).
            PetDisplay(28, 4, 5000), PetDisplay(28, 1, 5000), PetDisplay(30, 4, 5000), PetDisplay(40, 4, 9000), PetDisplay(46, 4, 9000))) {
            val dir = File(out, "${display.box}-${display.bits}").apply { mkdirs() }
            for (state in PetState.entries) {
                val blob = PetFrames.animation(sheet, state, display, bounds)
                File(dir, "${state.code}.bin").writeBytes(blob)
                println("${dir.name} $state ${blob.size} bytes")
            }
        }
    }
}
