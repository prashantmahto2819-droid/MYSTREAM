package com.vividstream.app

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.google.android.material.button.MaterialButton
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/** Hindi when the phone is set to Hindi, English otherwise. */
fun t(en: String, hi: String): String = if (Locale.getDefault().language == "hi") hi else en

fun Context.dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()
fun Context.toast(msg: String?) = Toast.makeText(this, msg ?: t("Something went wrong", "कुछ गड़बड़ हुई"), Toast.LENGTH_LONG).show()
fun fmtTime(ms: Long): String = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(ms))

const val C_BG = 0xFF0B0D16.toInt()
const val C_CARD = 0xFF141829.toInt()
const val C_LINE = 0xFF2A3050.toInt()
const val C_TEXT = 0xFFE8EAF3.toInt()
const val C_MUTED = 0xFF9AA3C7.toInt()
const val C_LIVE = 0xFFFF4D4D.toInt()
const val C_OK = 0xFF34D399.toInt()

fun Context.label(text: String, size: Float = 15f, color: Int = C_TEXT, bold: Boolean = false): TextView = TextView(this).apply {
    this.text = text
    textSize = size
    setTextColor(color)
    if (bold) setTypeface(typeface, Typeface.BOLD)
}

fun Context.card(): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    background = GradientDrawable().apply { setColor(C_CARD); cornerRadius = dp(16).toFloat(); setStroke(dp(1), C_LINE) }
    setPadding(dp(16), dp(14), dp(16), dp(14))
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = dp(12) }
}

fun Context.row(): LinearLayout = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) }
}

fun Context.button(text: String, tonal: Boolean = true, onClick: (View) -> Unit): MaterialButton = MaterialButton(this).apply {
    this.text = text
    isAllCaps = false
    if (tonal) { setBackgroundColor(0xFF1C2138.toInt()); setTextColor(Color.WHITE) }
    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { rightMargin = dp(8) }
    setOnClickListener(onClick)
}

fun Context.shareText(text: String) {
    val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    startActivity(Intent.createChooser(i, t("Share link", "लिंक शेयर करें")))
}
