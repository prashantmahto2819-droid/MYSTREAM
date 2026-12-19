package com.vividstream.app

import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch

class LoginActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Api.init(this)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(24), dp(48), dp(24), dp(24))
        }
        fun field(hint: String, type: Int, value: String = ""): EditText = EditText(this).apply {
            this.hint = hint
            inputType = type
            setText(value)
            setTextColor(C_TEXT)
            setHintTextColor(C_MUTED)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(10) }
        }
        val server = field(t("Server address, e.g. live.example.com", "सर्वर का पता, जैसे live.example.com"), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI, Api.server)
        val email = field(t("Email", "ईमेल"), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS, Api.email)
        val pass = field(t("Password", "पासवर्ड"), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        val msg = label("", 13f, C_LIVE)
        val go = button(t("Sign in", "लॉग इन"), tonal = false) {}
        go.setOnClickListener {
            val url = Api.cleanServer(server.text.toString())
            if (url == null) { msg.text = t("Type your dashboard address (it must be https).", "अपने डैशबोर्ड का पता लिखें (https होना चाहिए)."); return@setOnClickListener }
            go.isEnabled = false
            msg.text = ""
            lifecycleScope.launch {
                try {
                    Api.server = url
                    Api.login(email.text.toString().trim(), pass.text.toString())
                    pass.setText("")
                    startActivity(Intent(this@LoginActivity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK))
                    finish()
                } catch (e: Api.ApiError) {
                    msg.text = e.message
                } catch (e: Exception) {
                    msg.text = t("Could not reach the server. Check the address and your internet.", "सर्वर तक नहीं पहुँच पाए. पता और इंटरनेट जाँचें.")
                }
                go.isEnabled = true
            }
        }
        box.addView(label("Vivid Stream", 26f, bold = true))
        box.addView(label(t("Sign in to your own Vivid Stream server.", "अपने Vivid Stream सर्वर में लॉग इन करें."), 14f, C_MUTED))
        box.addView(server); box.addView(email); box.addView(pass)
        box.addView(go.apply { (layoutParams as LinearLayout.LayoutParams).topMargin = dp(16) })
        box.addView(msg)
        setContentView(ScrollView(this).apply { setBackgroundColor(C_BG); isFillViewport = true; addView(box) })
    }
}
