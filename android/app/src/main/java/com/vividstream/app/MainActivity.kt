package com.vividstream.app

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.Menu
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.lifecycle.lifecycleScope
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import com.google.android.material.bottomnavigation.BottomNavigationView
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/** Home, Destinations, Events and Meetings: native screens on top of the server's API. */
class MainActivity : AppCompatActivity() {
    private lateinit var content: LinearLayout
    private lateinit var refresh: SwipeRefreshLayout
    private var tab = TAB_HOME
    private var job: Job? = null
    private var quality = 720

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Api.init(this)
        if (!Api.loggedIn) { goLogin(); return }
        tab = savedInstanceState?.getInt("tab") ?: TAB_HOME

        content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(14), dp(14), dp(14), dp(24)) }
        refresh = SwipeRefreshLayout(this).apply {
            addView(ScrollView(this@MainActivity).apply { isFillViewport = true; addView(content) })
            setOnRefreshListener { load() }
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        val nav = BottomNavigationView(this).apply {
            menu.add(Menu.NONE, TAB_HOME, 0, t("Home", "होम")).setIcon(android.R.drawable.ic_menu_view)
            menu.add(Menu.NONE, TAB_DEST, 1, t("Destinations", "डेस्टिनेशन")).setIcon(android.R.drawable.ic_menu_send)
            menu.add(Menu.NONE, TAB_EVENTS, 2, t("Events", "इवेंट")).setIcon(android.R.drawable.ic_menu_my_calendar)
            menu.add(Menu.NONE, TAB_MEET, 3, t("Meetings", "मीटिंग")).setIcon(android.R.drawable.ic_menu_call)
            selectedItemId = tab
            setOnItemSelectedListener { tab = it.itemId; load(); true }
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(C_BG)
            addView(refresh); addView(nav)
        })
    }

    override fun onSaveInstanceState(outState: Bundle) { super.onSaveInstanceState(outState); outState.putInt("tab", tab) }
    override fun onResume() { super.onResume(); if (Api.loggedIn && ::content.isInitialized) load() }

    private fun goLogin() {
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    /** Runs a server call and shows a readable message if it fails; 401 sends the user back to sign in. */
    private fun task(block: suspend () -> Unit): Job = lifecycleScope.launch {
        try { block() } catch (e: Api.ApiError) {
            if (e.status == 401) { Api.sid = ""; goLogin() } else toast(e.message)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            toast(t("Could not reach the server. Check your internet.", "सर्वर तक नहीं पहुँच पाए. इंटरनेट जाँचें."))
        }
        refresh.isRefreshing = false
    }

    private fun load() {
        job?.cancel()
        refresh.isRefreshing = true
        job = task {
            when (tab) {
                TAB_DEST -> showDestinations(Api.obj("GET", "/api/status"))
                TAB_EVENTS -> showEvents(Api.arr("/api/events"))
                TAB_MEET -> showMeetings(Api.arr("/api/meetings"))
                else -> showHome(Api.obj("GET", "/api/status"), Api.arr("/api/events"))
            }
        }
    }

    private fun header(title: String) { content.removeAllViews(); content.addView(label(title, 22f, bold = true).apply { setPadding(0, 0, 0, dp(12)) }) }
    private fun empty(text: String) = content.addView(label(text, 14f, C_MUTED))

    // ---------------- Home ----------------
    private fun showHome(status: JSONObject, events: JSONArray) {
        header("Vivid Stream")
        val dests = status.getJSONArray("destinations")
        var on = 0
        for (i in 0 until dests.length()) if (dests.getJSONObject(i).optBoolean("enabled")) on++
        val ingest = status.getJSONObject("ingest")
        val now = System.currentTimeMillis()
        var upcoming = 0
        for (i in 0 until events.length()) if (events.getJSONObject(i).optLong("start_at") > now) upcoming++

        content.addView(card().apply {
            addView(label(t("Go live from this phone", "इस फ़ोन से लाइव जाएँ"), 17f, bold = true))
            addView(label(t("The camera goes to every destination that is switched on ($on now).", "कैमरा हर चालू डेस्टिनेशन पर जाता है (अभी $on)."), 13f, C_MUTED))
            val q = button(qualityText()) {}
            q.setOnClickListener {
                val opts = intArrayOf(480, 720, 1080)
                AlertDialog.Builder(this@MainActivity).setTitle(t("Quality", "क्वालिटी"))
                    .setItems(arrayOf(t("480p (mobile data)", "480p (मोबाइल डेटा)"), t("720p (good internet)", "720p (अच्छा इंटरनेट)"), t("1080p (very good internet)", "1080p (बहुत अच्छा इंटरनेट)"))) { _, w -> quality = opts[w]; q.text = qualityText() }
                    .show()
            }
            addView(row().apply { addView(q) })
            addView(row().apply {
                addView(button(t("Portrait live", "खड़ा लाइव"), tonal = false) { startLive(ingest, on, false) })
                addView(button(t("Landscape live", "आड़ा लाइव")) { startLive(ingest, on, true) })
            })
        })
        content.addView(card().apply {
            addView(label(t("Status", "स्थिति"), 17f, bold = true))
            val live = ingest.optBoolean("live")
            addView(label(if (live) t("● Receiving a stream now", "● अभी स्ट्रीम आ रही है") else t("No stream is coming in", "कोई स्ट्रीम नहीं आ रही"), 14f, if (live) C_LIVE else C_MUTED))
            addView(label(t("Destinations on: $on of ${dests.length()}", "चालू डेस्टिनेशन: ${dests.length()} में से $on"), 14f))
            addView(label(t("Upcoming events: $upcoming", "आने वाले इवेंट: $upcoming"), 14f))
            if (!status.isNull("mediamtxOk") && !status.optBoolean("mediamtxOk", true)) addView(label(t("The streaming engine on the server is not running.", "सर्वर का स्ट्रीमिंग इंजन नहीं चल रहा."), 13f, C_LIVE))
        })
        content.addView(card().apply {
            addView(label(Api.email, 14f, C_MUTED))
            addView(label(Api.server, 13f, C_MUTED))
            addView(row().apply {
                addView(button(t("Open full dashboard", "पूरा डैशबोर्ड खोलें")) { startActivity(Intent(Intent.ACTION_VIEW, MeetingActivity.uri("/"))) })
                addView(button(t("Sign out", "लॉग आउट")) { task { Api.logout(); goLogin() } })
            })
        })
    }

    private fun qualityText() = t("Quality: ${quality}p", "क्वालिटी: ${quality}p")

    private fun startLive(ingest: JSONObject, enabled: Int, landscape: Boolean) {
        val base = ingest.optString("url").trimEnd('/')
        val key = ingest.optString("key")
        if (base.isEmpty() || key.isEmpty()) { toast(t("The server did not give a stream address.", "सर्वर से स्ट्रीम का पता नहीं मिला.")); return }
        if (enabled == 0) { toast(t("Switch on at least one destination first.", "पहले कम से कम एक डेस्टिनेशन चालू करें.")); return }
        startActivity(Intent(this, LiveActivity::class.java).putExtra("url", "$base/$key").putExtra("height", quality).putExtra("landscape", landscape))
    }

    // ---------------- Destinations ----------------
    private fun showDestinations(status: JSONObject) {
        header(t("Destinations", "डेस्टिनेशन"))
        val dests = status.getJSONArray("destinations")
        if (dests.length() == 0) empty(t("No destinations yet. Add one below, or connect YouTube / Facebook from the dashboard.", "अभी कोई डेस्टिनेशन नहीं. नीचे से जोड़ें, या डैशबोर्ड से YouTube / Facebook जोड़ें."))
        for (i in 0 until dests.length()) {
            val d = dests.getJSONObject(i)
            content.addView(card().apply {
                val top = LinearLayout(this@MainActivity).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
                top.addView(LinearLayout(this@MainActivity).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
                    addView(label(d.optString("name"), 16f, bold = true))
                    val st = d.optString("status")
                    addView(label(d.optString("platform") + if (st.isNotEmpty()) " · $st" else "", 13f, if (st == "live" || st == "running") C_OK else C_MUTED))
                })
                top.addView(SwitchCompat(this@MainActivity).apply {
                    isChecked = d.optBoolean("enabled")
                    setOnCheckedChangeListener { v, checked ->
                        if (!v.isPressed) return@setOnCheckedChangeListener
                        task { Api.obj("PATCH", "/api/destinations/${d.getInt("id")}", JSONObject().put("enabled", checked)) }
                    }
                })
                addView(top)
                addView(row().apply {
                    addView(button(t("Delete", "हटाएँ")) {
                        AlertDialog.Builder(this@MainActivity).setMessage(t("Delete \"${d.optString("name")}\"?", "\"${d.optString("name")}\" हटाएँ?"))
                            .setPositiveButton(t("Delete", "हटाएँ")) { _, _ -> task { Api.call("DELETE", "/api/destinations/${d.getInt("id")}"); load() } }
                            .setNegativeButton(t("Cancel", "रद्द करें"), null).show()
                    })
                })
            })
        }
        content.addView(button(t("+ Add RTMP destination", "+ RTMP डेस्टिनेशन जोड़ें"), tonal = false) { addDestination() })
    }

    private fun input(hint: String, type: Int = InputType.TYPE_CLASS_TEXT): EditText = EditText(this).apply { this.hint = hint; inputType = type }
    private fun form(vararg views: android.view.View): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(8), dp(20), 0)
        for (v in views) addView(v)
    }

    private fun addDestination() {
        val name = input(t("Name, e.g. YouTube main", "नाम, जैसे YouTube मुख्य"))
        val url = input(t("RTMP server address (rtmp://…)", "RTMP सर्वर का पता (rtmp://…)"), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        val key = input(t("Stream key", "स्ट्रीम की"), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        AlertDialog.Builder(this).setTitle(t("Add destination", "डेस्टिनेशन जोड़ें")).setView(form(name, url, key))
            .setPositiveButton(t("Add", "जोड़ें")) { _, _ ->
                task {
                    Api.obj("POST", "/api/destinations", JSONObject().put("name", name.text.toString()).put("platform", "custom").put("rtmp_url", url.text.toString().trim()).put("stream_key", key.text.toString().trim()))
                    load()
                }
            }
            .setNegativeButton(t("Cancel", "रद्द करें"), null).show()
    }

    // ---------------- Events ----------------
    private fun showEvents(list: JSONArray) {
        header(t("Events", "इवेंट"))
        if (list.length() == 0) empty(t("No events yet.", "अभी कोई इवेंट नहीं है."))
        for (i in 0 until list.length()) {
            val e = list.getJSONObject(i)
            val link = Api.server + e.optString("path")
            content.addView(card().apply {
                addView(label(e.optString("title"), 16f, bold = true))
                addView(label(fmtTime(e.optLong("start_at")) + " · " + t("${e.optInt("regs")} registered", "${e.optInt("regs")} रजिस्टर"), 13f, C_MUTED))
                addView(row().apply {
                    addView(button(t("Share link", "लिंक शेयर करें")) { shareText("${e.optString("title")}\n$link") })
                    addView(button(t("Open page", "पेज खोलें")) { startActivity(Intent(Intent.ACTION_VIEW, MeetingActivity.uri(e.optString("path")))) })
                })
            })
        }
        content.addView(button(t("+ New event", "+ नया इवेंट"), tonal = false) { newEvent() })
    }

    private fun newEvent() {
        val title = input(t("Event title", "इवेंट का नाम"))
        val link = input(t("Live link (YouTube / Twitch / Facebook), optional", "लाइव लिंक (YouTube / Twitch / Facebook), वैकल्पिक"), InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI)
        AlertDialog.Builder(this).setTitle(t("New event", "नया इवेंट")).setView(form(title, link))
            .setPositiveButton(t("Pick date and time", "तारीख़ और समय चुनें")) { _, _ ->
                val c = Calendar.getInstance().apply { add(Calendar.HOUR_OF_DAY, 1); set(Calendar.MINUTE, 0) }
                DatePickerDialog(this, { _, y, m, d ->
                    TimePickerDialog(this, { _, h, min ->
                        c.set(y, m, d, h, min, 0)
                        task {
                            Api.obj("POST", "/api/events", JSONObject().put("title", title.text.toString()).put("start_at", c.timeInMillis).put("embed_url", link.text.toString().trim()))
                            load()
                        }
                    }, c.get(Calendar.HOUR_OF_DAY), 0, false).show()
                }, c.get(Calendar.YEAR), c.get(Calendar.MONTH), c.get(Calendar.DAY_OF_MONTH)).show()
            }
            .setNegativeButton(t("Cancel", "रद्द करें"), null).show()
    }

    // ---------------- Meetings ----------------
    private fun showMeetings(list: JSONArray) {
        header(t("Meetings", "मीटिंग"))
        if (list.length() == 0) empty(t("No meeting rooms yet.", "अभी कोई मीटिंग रूम नहीं है."))
        for (i in 0 until list.length()) {
            val m = list.getJSONObject(i)
            val link = Api.server + m.optString("path")
            content.addView(card().apply {
                addView(label(m.optString("title"), 16f, bold = true))
                val live = m.optBoolean("live")
                val extra = (if (m.optBoolean("has_code")) " · " + t("passcode", "पासकोड") else "") + (if (m.optBoolean("waiting")) " · " + t("waiting room", "वेटिंग रूम") else "")
                addView(label((if (live) t("In progress · ${m.optInt("people")}/${m.optInt("max")}", "चल रही है · ${m.optInt("people")}/${m.optInt("max")}") else t("Not started", "शुरू नहीं हुई")) + extra, 13f, if (live) C_OK else C_MUTED))
                addView(row().apply {
                    addView(button(if (live) t("Open room", "रूम खोलें") else t("Start meeting", "मीटिंग शुरू करें"), tonal = false) {
                        startActivity(Intent(this@MainActivity, MeetingActivity::class.java).putExtra("path", m.optString("path")))
                    })
                    addView(button(t("Share link", "लिंक शेयर करें")) { shareText("${m.optString("title")}\n$link") })
                })
            })
        }
        content.addView(button(t("+ New meeting", "+ नई मीटिंग"), tonal = false) { newMeeting() })
    }

    private fun newMeeting() {
        val title = input(t("Meeting name", "मीटिंग का नाम"))
        val code = input(t("Passcode (optional, 4+ characters)", "पासकोड (वैकल्पिक, 4+ अक्षर)"))
        val waiting = CheckBox(this).apply { text = t("Waiting room: I let each person in", "वेटिंग रूम: हर व्यक्ति को मैं अंदर आने दूँ") }
        AlertDialog.Builder(this).setTitle(t("New meeting", "नई मीटिंग")).setView(form(title, code, waiting))
            .setPositiveButton(t("Create", "बनाएँ")) { _, _ ->
                task {
                    Api.obj("POST", "/api/meetings", JSONObject().put("title", title.text.toString()).put("passcode", code.text.toString().trim()).put("waiting", waiting.isChecked))
                    load()
                }
            }
            .setNegativeButton(t("Cancel", "रद्द करें"), null).show()
    }

    companion object {
        private const val TAB_HOME = 1
        private const val TAB_DEST = 2
        private const val TAB_EVENTS = 3
        private const val TAB_MEET = 4
    }
}
