package org.virtueinitiative.virtue

import android.graphics.BitmapFactory
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions

object VirtueOcr {
    // Throws when the text can't be read. Returning "" would mean the picture holds none, and it
    // would be sent as it is (CLIENT-019). The native caller catches and clears the exception.
    @JvmStatic
    fun recognizeText(imageBytes: ByteArray, language: String?): String {
        val bitmap = checkNotNull(BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size)) {
            "could not decode the screenshot"
        }
        val image = InputImage.fromBitmap(bitmap, 0)
        val recognizer = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
        return try {
            val result = Tasks.await(recognizer.process(image))
            result.textBlocks.flatMap { block ->
                block.lines.flatMap { line ->
                    line.elements.map { element ->
                        // A word with no box can't be blacked out, so leaving it out would send it.
                        val box = checkNotNull(element.boundingBox) { "a recognized word has no box" }
                        "${element.text}|${box.left}|${box.top}|${box.right}|${box.bottom}"
                    }
                }
            }.joinToString("\n")
        } finally {
            recognizer.close()
        }
    }
}
