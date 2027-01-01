package org.virtueinitiative.virtue

import android.content.res.Resources
import java.text.DateFormat
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * How Status Details writes a timestamp (CLIENT-007): local time, then a
 * relative age in parentheses. The age wording is the same on every platform.
 */
object StatusTimestamp {
    /**
     * `Ns ago`, `Nm ago`, `Nh Mm ago` or `Nd Nh ago`, rounded down, without a
     * second unit of zero, or `in the future`.
     */
    fun age(res: Resources, ms: Long, nowMs: Long): String {
        val deltaMs = nowMs - ms
        if (deltaMs < 0) return res.getString(R.string.common_age_future)
        val secs = deltaMs / 1000
        if (secs < 60) return res.getString(R.string.common_age_seconds, secs.toString())
        if (secs < 3600) return res.getString(R.string.common_age_minutes, (secs / 60).toString())
        if (secs < 86_400) {
            val hours = (secs / 3600).toString()
            val minutes = secs % 3600 / 60
            return if (minutes == 0L) res.getString(R.string.common_age_hours, hours)
            else res.getString(R.string.common_age_hours_minutes, hours, minutes.toString())
        }
        val days = (secs / 86_400).toString()
        val hours = secs % 86_400 / 3600
        return if (hours == 0L) res.getString(R.string.common_age_days, days)
        else res.getString(R.string.common_age_days_hours, days, hours.toString())
    }

    /** `2026-11-11 19:32:05 (5m ago)`, or `<none>` for an absent value (zero or less). */
    fun full(res: Resources, ms: Long, nowMs: Long = System.currentTimeMillis()): String {
        if (ms <= 0L) return res.getString(R.string.common_value_none)
        val stamp = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US).format(Date(ms))
        return "$stamp (${age(res, ms, nowMs)})"
    }

    /** For a summary row: `7:32 PM (5m ago)`, with the date in front when it isn't today. */
    fun short(res: Resources, ms: Long, nowMs: Long = System.currentTimeMillis()): String {
        val time = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(ms))
        val stamp =
            if (sameDay(ms, nowMs)) time
            else "${DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(ms))}, $time"
        return "$stamp (${age(res, ms, nowMs)})"
    }

    private fun sameDay(a: Long, b: Long): Boolean {
        val first = Calendar.getInstance().apply { timeInMillis = a }
        val second = Calendar.getInstance().apply { timeInMillis = b }
        return first.get(Calendar.YEAR) == second.get(Calendar.YEAR) &&
            first.get(Calendar.DAY_OF_YEAR) == second.get(Calendar.DAY_OF_YEAR)
    }
}
