package org.virtueinitiative.virtue

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

class LicensesScreenTest {
    // CLIENT-030: the overflow menu lists "Licenses" after "Report an issue",
    // before the items only a signed-in user sees.
    @Test
    fun theMenuListsLicenses() {
        val items = DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(File("src/main/res/menu/home_menu.xml")).getElementsByTagName("item")
        val ids = (0 until items.length).map {
            (items.item(it) as Element).getAttribute("android:id").removePrefix("@+id/")
        }
        assertEquals(
            listOf(
                "menu_setup_steps", "menu_status_details", "menu_what_virtue_monitors",
                "menu_report_issue", "menu_licenses", "menu_delete_account", "menu_sign_out", "menu_build",
            ),
            ids,
        )
        val strings = File("src/main/res/values/strings.xml").readText()
        assertTrue(strings.contains("""<string name="menu_licenses">Licenses</string>"""))
    }

    // CLIENT-030: Licenses shows the whole notices file. The list splits it into
    // pieces, and the pieces together must be the file, with none of them huge.
    @Test
    fun thePiecesMakeUpTheWholeFile() {
        val long = (1..3000).joinToString("\n") { if (it % 7 == 0) "" else "line $it of a license" }
        val noBlankLines = (1..3000).joinToString("\n") { "line $it with no paragraph break" }
        val cases = listOf("", "one line", "a\n\nb\n", "\n\n\n", long, noBlankLines)
        for (text in cases) {
            val chunks = noticeChunks(text, size = 400)
            assertEquals(text, chunks.joinToString("\n"))
            assertTrue(chunks.all { it.length < 400 * 4 + 100 })
        }
        // Pieces end before a blank line where one comes soon enough.
        assertTrue(noticeChunks(long, size = 400).drop(1).all { it.startsWith("\n") })
    }
}
