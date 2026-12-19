package com.vividstream.app

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.concurrent.TimeUnit

/** Talks to the user's own Vivid Stream server. Only the session token is kept on the phone, never the password. */
object Api {
    class ApiError(val status: Int, message: String) : Exception(message)

    private lateinit var prefs: SharedPreferences
    private val json = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(false)
        .build()

    fun init(ctx: Context) {
        if (!::prefs.isInitialized) prefs = ctx.applicationContext.getSharedPreferences("vivid", Context.MODE_PRIVATE)
    }

    var server: String
        get() = prefs.getString("server", "") ?: ""
        set(v) { prefs.edit().putString("server", v).apply() }
    var sid: String
        get() = prefs.getString("sid", "") ?: ""
        set(v) { prefs.edit().putString("sid", v).apply() }
    var email: String
        get() = prefs.getString("email", "") ?: ""
        set(v) { prefs.edit().putString("email", v).apply() }

    val loggedIn: Boolean get() = server.isNotEmpty() && sid.isNotEmpty()
    val host: String get() = try { URI(server).host ?: "" } catch (e: Exception) { "" }

    /** "live.example.com" or a full address. https only; http is accepted for a LAN / test server. */
    fun cleanServer(input: String): String? {
        var s = input.trim().trimEnd('/')
        if (s.isEmpty()) return null
        if (!s.startsWith("http://", true) && !s.startsWith("https://", true)) s = "https://$s"
        val u = try { URI(s) } catch (e: Exception) { return null }
        val h = u.host ?: return null
        val lan = h == "localhost" || h.startsWith("10.") || h.startsWith("192.168.") || Regex("^172\\.(1[6-9]|2\\d|3[01])\\.").containsMatchIn(h)
        if (u.scheme.equals("https", true) || (u.scheme.equals("http", true) && lan)) {
            return u.scheme.lowercase() + "://" + h + (if (u.port > 0) ":" + u.port else "")
        }
        return null
    }

    suspend fun call(method: String, path: String, body: JSONObject? = null): String = withContext(Dispatchers.IO) {
        val rb = Request.Builder().url(server + path)
            .header("X-Requested-With", "vivid")
            .header("Accept", "application/json")
        if (sid.isNotEmpty()) rb.header("Cookie", "sid=$sid")
        val payload = (body?.toString() ?: "{}").toRequestBody(json)
        rb.method(method, if (method == "GET") null else payload)
        client.newCall(rb.build()).execute().use { res ->
            for (c in res.headers("Set-Cookie")) {
                val m = Regex("^sid=([^;]*)").find(c)
                if (m != null) sid = m.groupValues[1]
            }
            val text = res.body?.string() ?: ""
            if (!res.isSuccessful) {
                val msg = try { JSONObject(text).optString("error") } catch (e: Exception) { "" }
                throw ApiError(res.code, msg.ifEmpty { "Error ${res.code}" })
            }
            text
        }
    }

    suspend fun obj(method: String, path: String, body: JSONObject? = null): JSONObject = JSONObject(call(method, path, body))
    suspend fun arr(path: String): JSONArray = JSONArray(call("GET", path))

    suspend fun login(email: String, password: String) {
        sid = ""
        call("POST", "/api/login", JSONObject().put("email", email).put("password", password))
        if (sid.isEmpty()) throw ApiError(0, "The server did not start a session")
        this.email = email
    }

    suspend fun logout() {
        try { call("POST", "/api/logout") } catch (e: Exception) { /* signed out locally anyway */ }
        sid = ""
    }
}
