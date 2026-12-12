package org.virtueinitiative.virtue

import android.content.Context
import android.graphics.Typeface
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.TextView

/** The third party notices the build packages into the app's assets (CLIENT-038). */
const val NOTICES_ASSET = "THIRD_PARTY_NOTICES.txt"

/**
 * Splits the notices into pieces of about [size] characters for the Licenses
 * list (CLIENT-030), so only the pieces on screen are laid out. Pieces end
 * before a blank line where they can, and at any line past four times [size],
 * and joining them with newlines gives back the whole text.
 */
fun noticeChunks(text: String, size: Int = 4000): List<String> {
    val chunks = mutableListOf<String>()
    val lines = mutableListOf<String>()
    var length = 0
    for (line in text.split('\n')) {
        if (length >= size && (line.isBlank() || length >= size * 4)) {
            chunks += lines.joinToString("\n")
            lines.clear()
            length = 0
        }
        lines += line
        length += line.length + 1
    }
    chunks += lines.joinToString("\n")
    return chunks
}

/** One selectable, monospaced text view per piece of the notices. */
class NoticesAdapter(private val context: Context, private val chunks: List<String>) : BaseAdapter() {
    override fun getCount() = chunks.size
    override fun getItem(position: Int) = chunks[position]
    override fun getItemId(position: Int) = position.toLong()

    override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
        val view = convertView as? TextView ?: TextView(context).apply {
            typeface = Typeface.MONOSPACE
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(context.color(R.color.ink))
            setTextIsSelectable(true)
            setPadding(context.dp(20), 0, context.dp(20), 0)
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
            )
        }
        view.text = chunks[position]
        return view
    }
}
