package com.kitemcp.app

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private val mcpUrl = "https://mcp.kite.trade/mcp"
    private var mcpSessionId: String? = null
    private var pendingVerifier: String? = null
    private var pendingState: String? = null
    private var pendingClientId: String? = null
    private var pendingRedirectUri: String? = null

    private val prefs by lazy { getSharedPreferences("kite_mcp_prefs", MODE_PRIVATE) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            settings.allowContentAccess = true
            addJavascriptInterface(AndroidBridge(), "AndroidBridge")
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean {
                    if (url.startsWith("http://") || url.startsWith("https://")) {
                        startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                        return true
                    }
                    return false
                }
            }
            loadUrl("file:///android_asset/index.html")
        }
        setContentView(webView)
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 101)
        }
        scheduleMarketOpenAlarm()
        handleOAuthIntent(intent)
    }

    private fun scheduleMarketOpenAlarm() {
        val am = getSystemService(ALARM_SERVICE) as android.app.AlarmManager
        val pi = android.app.PendingIntent.getBroadcast(
            this, 1001, Intent(this, MarketOpenReceiver::class.java),
            android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
        )
        val cal = java.util.Calendar.getInstance(java.util.TimeZone.getTimeZone("Asia/Kolkata")).apply {
            set(java.util.Calendar.HOUR_OF_DAY, 9)
            set(java.util.Calendar.MINUTE, 15)
            set(java.util.Calendar.SECOND, 0)
            if (before(java.util.Calendar.getInstance())) add(java.util.Calendar.DAY_OF_YEAR, 1)
        }
        am.setInexactRepeating(android.app.AlarmManager.RTC_WAKEUP, cal.timeInMillis, android.app.AlarmManager.INTERVAL_DAY, pi)
    }

    override fun onResume() {
        super.onResume()
        val token = prefs.getString("access_token", "") ?: ""
        if (token.isNotEmpty()) {
            webView.post { webView.evaluateJavascript("if (typeof loadTools === 'function') loadTools();", null) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleOAuthIntent(intent)
    }

    private fun handleOAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.path != "/callback") return
        val code = data.getQueryParameter("code")
        val state = data.getQueryParameter("state")
        val err = data.getQueryParameter("error_description") ?: data.getQueryParameter("error")
        if (err != null) {
            webView.post { webView.loadUrl("file:///android_asset/index.html#oauth=error&msg=${URLEncoder.encode(err, "UTF-8")}") }
            return
        }
        val verifier = pendingVerifier
        val clientId = pendingClientId ?: ""
        val redirect = pendingRedirectUri ?: ""
        if (code == null || verifier == null || state != pendingState) return
        Thread {
            try {
                val body = "grant_type=authorization_code&code=${URLEncoder.encode(code, "UTF-8")}" +
                    "&redirect_uri=${URLEncoder.encode(redirect, "UTF-8")}" +
                    "&client_id=${URLEncoder.encode(clientId, "UTF-8")}" +
                    "&code_verifier=${URLEncoder.encode(verifier, "UTF-8")}"
                val (status, resp) = httpCall("POST", "https://mcp.kite.trade/token", mapOf("Content-Type" to "application/x-www-form-urlencoded"), body)
                val json = JSONObject(resp)
                if (status in 200..299 && json.has("access_token")) {
                    prefs.edit().putString("access_token", json.getString("access_token")).apply()
                    mcpSessionId = null
                    webView.post { webView.loadUrl("file:///android_asset/index.html#oauth=success") }
                } else {
                    val msg = json.optString("error_description", "Token exchange failed")
                    webView.post { webView.loadUrl("file:///android_asset/index.html#oauth=error&msg=${URLEncoder.encode(msg, "UTF-8")}") }
                }
            } catch (e: Exception) {
                webView.post { webView.loadUrl("file:///android_asset/index.html#oauth=error&msg=${URLEncoder.encode(e.message ?: "Error", "UTF-8")}") }
            }
        }.start()
    }

    inner class AndroidBridge {
        @JavascriptInterface
        fun startOAuth() {
            Thread {
                try {
                    val server = java.net.ServerSocket(0, 1, java.net.InetAddress.getByName("127.0.0.1"))
                    server.soTimeout = 180000
                    val port = server.localPort
                    val dynamicRedirect = "http://127.0.0.1:$port/callback"

                    val regBody = JSONObject().apply {
                        put("client_name", "Kite MCP Chat Android")
                        put("redirect_uris", JSONArray().put(dynamicRedirect))
                        put("grant_types", JSONArray().put("authorization_code"))
                        put("response_types", JSONArray().put("code"))
                        put("token_endpoint_auth_method", "none")
                    }.toString()
                    val (_, resp) = httpCall("POST", "https://mcp.kite.trade/register", mapOf("Content-Type" to "application/json"), regBody)
                    val clientId = JSONObject(resp).getString("client_id")

                    val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
                    val verifier = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
                    val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())
                    val challenge = Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
                    val stateBytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
                    val state = Base64.encodeToString(stateBytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
                    pendingVerifier = verifier
                    pendingState = state
                    pendingClientId = clientId
                    pendingRedirectUri = dynamicRedirect

                    val authUrl = "https://mcp.kite.trade/authorize?response_type=code" +
                        "&client_id=${URLEncoder.encode(clientId, "UTF-8")}" +
                        "&redirect_uri=${URLEncoder.encode(dynamicRedirect, "UTF-8")}" +
                        "&code_challenge=$challenge&code_challenge_method=S256&state=$state&scope=default"

                    Thread {
                        try {
                            val sock = server.accept()
                            val reqLine = sock.getInputStream().bufferedReader().readLine() ?: ""
                            val pathPart = reqLine.split(" ").getOrNull(1) ?: ""
                            val uri = Uri.parse("http://127.0.0.1:$port$pathPart")
                            val html = "<html><body style='background:#0f172a;color:#f8fafc;font-family:sans-serif;text-align:center;padding:3rem;'><h2>Login Complete</h2><p>You can close this tab and return to Kite MCP Chat.</p></body></html>"
                            sock.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${html.length}\r\n\r\n$html".toByteArray())
                            sock.close()
                            server.close()
                            handleOAuthIntent(Intent(Intent.ACTION_VIEW, uri))
                        } catch (_: Exception) {
                            try { server.close() } catch (_: Exception) {}
                        }
                    }.start()

                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(authUrl)))
                } catch (e: Exception) {
                    val msg = URLEncoder.encode(e.message ?: "OAuth start failed", "UTF-8")
                    webView.post { webView.loadUrl("file:///android_asset/index.html#oauth=error&msg=$msg") }
                }
            }.start()
        }

        @JavascriptInterface
        fun showNotification(title: String, body: String) {
            MarketOpenReceiver.showNotification(this@MainActivity, title, body)
        }

        @JavascriptInterface
        fun requestAsync(reqId: String, method: String, path: String, headersJson: String, body: String) {
            Thread {
                val res = request(method, path, headersJson, body)
                val b64 = Base64.encodeToString(res.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
                webView.post {
                    webView.evaluateJavascript("window.__bridgeResolve('$reqId', '$b64')", null)
                }
            }.start()
        }

        @JavascriptInterface
        fun request(method: String, path: String, headersJson: String, body: String): String {
            return try {
                val reqHeaders = JSONObject(headersJson.ifEmpty { "{}" })
                val manualAuth = reqHeaders.optString("Authorization", "")
                val savedToken = prefs.getString("access_token", "") ?: ""
                val auth = manualAuth.ifEmpty { if (savedToken.isNotEmpty()) "Bearer $savedToken" else "" }

                val (status, respBody) = when {
                    path == "/api/oauth/status" -> 200 to JSONObject().put("authenticated", savedToken.isNotEmpty()).toString()
                    path == "/api/oauth/logout" -> {
                        prefs.edit().remove("access_token").apply()
                        mcpSessionId = null
                        200 to JSONObject().put("ok", true).toString()
                    }
                    path == "/api/health" -> {
                        val (s, _) = httpCall("GET", mcpUrl, emptyMap(), null)
                        200 to JSONObject().put("ok", true).put("mcpUrl", mcpUrl).put("upstreamStatus", s).toString()
                    }
                    path.startsWith("/api/models") -> {
                        val key = Uri.parse("http://x$path").getQueryParameter("key") ?: ""
                        if (key.isEmpty()) 400 to """{"error":"API key required"}"""
                        else {
                            val (s, r) = httpCall("GET", "https://generativelanguage.googleapis.com/v1beta/models?key=${URLEncoder.encode(key, "UTF-8")}", emptyMap(), null)
                            if (s !in 200..299) s to r
                            else {
                                val arr = JSONObject(r).optJSONArray("models") ?: JSONArray()
                                val out = JSONArray()
                                for (i in 0 until arr.length()) {
                                    val m = arr.getJSONObject(i)
                                    val methods = m.optJSONArray("supportedGenerationMethods")?.toString() ?: ""
                                    if (methods.contains("generateContent")) out.put(m.getString("name").removePrefix("models/"))
                                }
                                200 to JSONObject().put("models", out).toString()
                            }
                        }
                    }
                    path == "/api/mcp" -> callMcp(auth, body)
                    path == "/api/cud" -> {
                        val j = JSONObject(body)
                        val rpc = JSONObject().put("jsonrpc", "2.0").put("id", System.currentTimeMillis()).put("method", "tools/call")
                            .put("params", JSONObject().put("name", j.getString("toolName")).put("arguments", j.optJSONObject("arguments") ?: JSONObject()))
                        callMcp(auth, rpc.toString())
                    }
                    path == "/api/chat" || path == "/api/dashboard" || path == "/api/market" -> runGeminiLoop(path, auth, body)
                    else -> 404 to """{"error":"Not found"}"""
                }
                JSONObject().put("status", status).put("body", respBody).toString()
            } catch (e: Exception) {
                JSONObject().put("status", 500).put("body", JSONObject().put("error", e.message ?: "Error").toString()).toString()
            }
        }
    }

    private fun ensureMcpSession(auth: String): String? {
        if (mcpSessionId != null) return mcpSessionId
        val headers = mutableMapOf("Content-Type" to "application/json", "Accept" to "application/json, text/event-stream")
        if (auth.isNotEmpty()) headers["Authorization"] = auth
        val initBody = """{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"Kite MCP Android","version":"1.0.0"}}}"""
        val conn = (URL(mcpUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
            outputStream.write(initBody.toByteArray())
        }
        val sid = conn.getHeaderField("Mcp-Session-Id")
        conn.disconnect()
        if (sid != null) {
            mcpSessionId = sid
            headers["Mcp-Session-Id"] = sid
            httpCall("POST", mcpUrl, headers, """{"jsonrpc":"2.0","method":"notifications/initialized"}""")
        }
        return mcpSessionId
    }

    private fun callMcp(auth: String, body: String): Pair<Int, String> {
        val sid = ensureMcpSession(auth)
        val headers = mutableMapOf("Content-Type" to "application/json", "Accept" to "application/json, text/event-stream")
        if (auth.isNotEmpty()) headers["Authorization"] = auth
        if (sid != null) headers["Mcp-Session-Id"] = sid
        val (s, r) = httpCall("POST", mcpUrl, headers, body)
        return s to parseSse(r)
    }

    private fun parseSse(text: String): String {
        return try { JSONObject(text); text } catch (_: Exception) {
            val line = text.lines().lastOrNull { it.startsWith("data:") && !it.contains("[DONE]") }
            line?.removePrefix("data:")?.trim() ?: JSONObject().put("raw", text).toString()
        }
    }

    private fun sanitizeSchema(obj: Any?): Any? {
        return when (obj) {
            is JSONObject -> JSONObject().also { out ->
                obj.keys().forEach { k -> if (k != "additionalProperties" && k != "\$schema") out.put(k, sanitizeSchema(obj.get(k))) }
            }
            is JSONArray -> JSONArray().also { out -> for (i in 0 until obj.length()) out.put(sanitizeSchema(obj.get(i))) }
            else -> obj
        }
    }

    private fun runGeminiLoop(path: String, auth: String, rawBody: String): Pair<Int, String> {
        val req = JSONObject(rawBody)
        val apiKey = req.optString("apiKey", "")
        if (apiKey.isEmpty()) return 400 to """{"error":"Gemini API key is required"}"""
        val model = req.optString("model", "gemini-3.5-flash-lite")
        val tools = req.optJSONArray("tools") ?: JSONArray()
        val fnDecls = JSONArray()
        for (i in 0 until tools.length()) {
            val t = tools.getJSONObject(i)
            fnDecls.put(JSONObject().put("name", t.getString("name")).put("description", t.optString("description", ""))
                .put("parameters", sanitizeSchema(t.optJSONObject("inputSchema") ?: JSONObject().put("type", "object").put("properties", JSONObject()))))
        }

        val contents = JSONArray()
        if (path == "/api/chat") {
            val msgs = req.optJSONArray("messages") ?: JSONArray()
            for (i in 0 until msgs.length()) {
                val m = msgs.getJSONObject(i)
                contents.put(JSONObject().put("role", if (m.getString("role") == "assistant") "model" else "user")
                    .put("parts", JSONArray().put(JSONObject().put("text", m.getString("text")))))
            }
        } else if (path == "/api/dashboard") {
            contents.put(JSONObject().put("role", "user").put("parts", JSONArray().put(JSONObject().put("text",
                "Fetch my equity holdings, mutual fund holdings, and available cash/margins using the Kite tools. Sum BOTH equity AND mutual fund current values for totalValue, and sum BOTH equity AND mutual fund P&L for totalPnl. Include ALL Mutual Fund holdings (with sub: 'Mutual Fund') AND ALL Equity holdings (with sub: 'Equity') in holdings. Return ONLY valid JSON: {\"totalValue\": number, \"totalPnl\": number, \"mfValue\": number, \"cash\": number|null, \"riskScore\": number, \"riskLabel\": string, \"bars\": [{\"label\": string, \"pct\": number}], \"opportunities\": [{\"title\": string, \"action\": string, \"impact\": string}], \"holdings\": [{\"name\": string, \"sub\": string, \"value\": number, \"pnl\": number}]}."))))
        } else {
            val sym = req.optString("symbol", "")
            contents.put(JSONObject().put("role", "user").put("parts", JSONArray().put(JSONObject().put("text",
                "Use the Kite market tool to research \"$sym\". Return ONLY valid JSON: {\"symbol\": string, \"price\": number, \"changePct\": number, \"trend\": string, \"support\": number, \"resistance\": number, \"prediction\": string, \"series\": [number, ...]}."))))
        }

        val geminiUrl = "https://generativelanguage.googleapis.com/v1beta/models/${URLEncoder.encode(model, "UTF-8")}:generateContent?key=${URLEncoder.encode(apiKey, "UTF-8")}"
        val toolCallsLog = JSONArray()

        for (step in 0 until 5) {
            val gBody = JSONObject().put("contents", contents)
            if (fnDecls.length() > 0) gBody.put("tools", JSONArray().put(JSONObject().put("functionDeclarations", fnDecls)))
            val (gs, gr) = httpCall("POST", geminiUrl, mapOf("Content-Type" to "application/json"), gBody.toString())
            if (gs !in 200..299) {
                val msg = try { JSONObject(gr).optJSONObject("error")?.optString("message") ?: gr } catch (_: Exception) { gr }
                return gs to JSONObject().put("error", msg).toString()
            }

            val parts = JSONObject(gr).optJSONArray("candidates")?.optJSONObject(0)?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
            val fnParts = mutableListOf<JSONObject>()
            for (i in 0 until parts.length()) if (parts.getJSONObject(i).has("functionCall")) fnParts.add(parts.getJSONObject(i))

            if (fnParts.isEmpty()) {
                val sb = StringBuilder()
                for (i in 0 until parts.length()) sb.append(parts.getJSONObject(i).optString("text", "")).append("\n")
                val text = sb.toString().trim()
                return if (path == "/api/chat") {
                    200 to JSONObject().put("reply", text).put("toolCalls", toolCallsLog).toString()
                } else {
                    val m = Regex("\\{[\\s\\S]*\\}").find(text)
                    if (m != null) 200 to m.value else 500 to """{"error":"Invalid JSON from model"}"""
                }
            }

            val modelParts = JSONArray()
            val respParts = JSONArray()
            for (fp in fnParts) {
                modelParts.put(fp)
                val fc = fp.getJSONObject("functionCall")
                val name = fc.getString("name")
                val args = fc.optJSONObject("args") ?: JSONObject()
                toolCallsLog.put(JSONObject().put("name", name).put("args", args))
                val rpc = JSONObject().put("jsonrpc", "2.0").put("id", System.currentTimeMillis()).put("method", "tools/call")
                    .put("params", JSONObject().put("name", name).put("arguments", args)).toString()
                val (_, mcpR) = callMcp(auth, rpc)
                respParts.put(JSONObject().put("functionResponse", JSONObject().put("name", name).put("response", JSONObject().put("result", JSONObject(mcpR)))))
            }
            contents.put(JSONObject().put("role", "model").put("parts", modelParts))
            contents.put(JSONObject().put("role", "user").put("parts", respParts))
        }
        return 500 to """{"error":"Timed out"}"""
    }

    private fun httpCall(method: String, urlStr: String, headers: Map<String, String>, body: String?): Pair<Int, String> {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 15000
            readTimeout = 45000
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
            if (body != null) {
                doOutput = true
                outputStream.write(body.toByteArray())
            }
        }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.bufferedReader()?.readText() ?: ""
        conn.disconnect()
        return code to text
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }
}
