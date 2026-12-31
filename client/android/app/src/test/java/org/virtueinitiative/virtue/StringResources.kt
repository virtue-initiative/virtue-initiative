package org.virtueinitiative.virtue

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

/**
 * Every `<string>` in the default language, by name: the hand-written strings.xml and the
 * strings_generated.xml that scripts/text.ts writes. The text is unescaped as Android shows it.
 */
fun stringResources(): Map<String, String> =
    listOf("strings.xml", "strings_generated.xml")
        .map { File("src/main/res/values/$it") }
        .filter { it.exists() }
        .flatMap { file ->
            val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
                .getElementsByTagName("string")
            (0 until nodes.length).map { nodes.item(it) as Element }
        }
        .associate { it.getAttribute("name") to it.textContent.replace("\\'", "'").replace("\\\"", "\"") }
