package de.funkkreis.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Die einzige Bildschirmseite der App: eine Web-Ansicht, die die Funkkreis-
 * Web-App vom eigenen Server zeigt.
 *
 * Die App selbst (Chats, Funk, Anrufe …) ist in PHP/HTML/CSS/JavaScript
 * geschrieben und liegt auf dem Server. Diese Klasse ergänzt nur, was eine
 * Webseite allein nicht kann: Berechtigungen (Mikrofon, Kamera, Standort),
 * Dateiauswahl, Downloads und den Start des Hintergrunddienstes.
 */
class MainActivity : Activity() {

    private lateinit var prefs: Prefs
    private lateinit var root: FrameLayout
    private lateinit var web: WebView

    /** Zeigt die Web-Ansicht gerade eine Seite des eigenen Servers (oder die Einrichtungsseite)? */
    @Volatile
    var trustedPage = false
        private set

    private var pageReady = false
    private var clearHistoryOnLoad = false
    private var pendingChatId = 0

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraFile: File? = null
    private var pendingMediaRequest: PermissionRequest? = null
    private var pendingGeo: Pair<String, GeolocationPermissions.Callback>? = null
    private var pendingDownload: (() -> Unit)? = null

    // Aktualisierung der App
    private var updating = false
    private var pendingInstall: File? = null

    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null

    // ------------------------------------------------------------------
    // Lebenszyklus
    // ------------------------------------------------------------------

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        if (prefs.serverUrl.isEmpty() && BuildConfig.DEFAULT_SERVER_URL.isNotEmpty()) {
            prefs.serverUrl = normalizeUrl(BuildConfig.DEFAULT_SERVER_URL) ?: ""
        }
        Notifier.createChannels(this)

        root = FrameLayout(this)
        web = WebView(this)
        root.addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
        setupWebView()

        pendingChatId = intent?.getIntExtra(EXTRA_CHAT, 0) ?: 0
        File(cacheDir, "camera").listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 86_400_000L) it.delete() }
        File(cacheDir, "update").listFiles()?.forEach { it.delete() }      // Reste einer früheren Aktualisierung
        loadStart()
        if (prefs.loggedIn) PushService.start(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        pendingChatId = intent.getIntExtra(EXTRA_CHAT, 0)
        deliverPendingChat()
    }

    override fun onStart() {
        super.onStart()
        AppState.activityVisible = true
        Notifier.cancelAllButStatus(this)
    }

    override fun onStop() {
        super.onStop()
        AppState.activityVisible = false
        CookieManager.getInstance().flush()
        // Die Web-Ansicht wird absichtlich NICHT pausiert: so kann sie im Hintergrund
        // weiter Funksprüche live abspielen, solange Android die App laufen lässt.
    }

    override fun onDestroy() {
        fileCallback?.onReceiveValue(null)
        fileCallback = null
        root.removeView(web)
        web.destroy()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            fullscreenView != null -> chrome.onHideCustomView()
            web.canGoBack() -> web.goBack()
            else -> moveTaskToBack(true)      // App nicht beenden, nur in den Hintergrund
        }
    }

    // ------------------------------------------------------------------
    // Web-Ansicht
    // ------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.mediaPlaybackRequiresUserGesture = false      // Funksprüche dürfen von selbst starten
        s.allowFileAccess = false
        s.setSupportZoom(false)
        s.textZoom = 100
        s.setGeolocationEnabled(true)
        s.userAgentString = s.userAgentString + " FunkkreisApp/" + BuildConfig.VERSION_NAME

        CookieManager.getInstance().setAcceptCookie(true)
        web.setBackgroundColor(getColor(R.color.window_bg))
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.isVerticalScrollBarEnabled = false
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        web.addJavascriptInterface(Bridge(this), "FunkkreisNative")
        web.webViewClient = client
        web.webChromeClient = chrome
        web.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            download(url, userAgent, contentDisposition, mimeType)
        }
    }

    /** Lädt die Web-App vom Server – oder die Einrichtungsseite, wenn noch kein Server bekannt ist. */
    fun loadStart() {
        clearHistoryOnLoad = true
        if (prefs.serverUrl.isEmpty()) web.loadUrl(SETUP_PAGE) else web.loadUrl(prefs.serverUrl)
    }

    private fun isServerUrl(url: String?): Boolean =
        url != null && prefs.serverUrl.isNotEmpty() && url.startsWith(prefs.serverUrl)

    private fun isAppUrl(url: String?): Boolean =
        isServerUrl(url) || (url != null && url.startsWith("file:///android_asset/"))

    /**
     * Leitet der Server auf dieselbe Adresse in anderer Schreibweise um (mit/ohne "www.",
     * andere Groß-/Kleinschreibung im Pfad), wird diese als neue Server-Adresse gemerkt.
     */
    private fun adoptRedirect(target: Uri): Boolean {
        if (prefs.serverUrl.isEmpty() || target.scheme != "https") return false
        val server = Uri.parse(prefs.serverUrl)
        val oldHost = (server.host ?: "").lowercase().removePrefix("www.")
        val newHost = (target.host ?: "").lowercase().removePrefix("www.")
        val basePath = server.path ?: "/"
        val targetPath = target.path ?: "/"
        if (oldHost.isEmpty() || oldHost != newHost || !targetPath.startsWith(basePath, ignoreCase = true)) return false
        val port = if (target.port > 0) ":" + target.port else ""
        prefs.serverUrl = "https://" + target.host + port + targetPath.substring(0, basePath.length)
        return true
    }

    /** Gleiche Herkunft (Protokoll, Rechner, Port) wie der eingestellte Server? */
    private fun isServerOrigin(origin: Uri?): Boolean {
        if (origin == null || prefs.serverUrl.isEmpty()) return false
        val s = Uri.parse(prefs.serverUrl)
        return origin.scheme == s.scheme && origin.host.equals(s.host, ignoreCase = true) && origin.port == s.port
    }

    private val client = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            if (isAppUrl(url)) return false
            // Der Server leitet auf eine andere Schreibweise seiner Adresse um (z. B. mit "www."):
            // diese Adresse übernehmen, statt den Browser zu öffnen
            if (request.isForMainFrame && request.isRedirect && adoptRedirect(request.url)) return false
            openExternal(request.url)           // fremde Links im Browser bzw. der passenden App öffnen
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            trustedPage = isAppUrl(url)
            pageReady = false
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (clearHistoryOnLoad) {
                view.clearHistory()
                clearHistoryOnLoad = false
            }
            if (isServerUrl(url)) {
                pageReady = true
                deliverPendingChat()
            }
            CookieManager.getInstance().flush()
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) {
                clearHistoryOnLoad = true
                view.loadUrl(OFFLINE_PAGE)
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            recreate()                          // Web-Ansicht ist abgestürzt -> Seite neu aufbauen
            return true
        }
    }

    private val chrome = object : WebChromeClient() {

        /** Die Web-App möchte Mikrofon und/oder Kamera benutzen. */
        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread {
                if (!isServerOrigin(request.origin)) {
                    request.deny()
                    return@runOnUiThread
                }
                val wanted = request.resources.filter {
                    it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                }
                if (wanted.isEmpty()) {
                    request.deny()
                    return@runOnUiThread
                }
                val missing = wanted.map {
                    if (it == PermissionRequest.RESOURCE_AUDIO_CAPTURE) Manifest.permission.RECORD_AUDIO else Manifest.permission.CAMERA
                }.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }

                if (missing.isEmpty()) {
                    request.grant(wanted.toTypedArray())
                } else {
                    pendingMediaRequest?.deny()
                    pendingMediaRequest = request
                    requestPermissions(missing.toTypedArray(), REQ_MEDIA)
                }
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (pendingMediaRequest == request) pendingMediaRequest = null
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            if (!isServerOrigin(Uri.parse(origin))) {
                callback.invoke(origin, false, false)
                return
            }
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
            ) {
                callback.invoke(origin, true, false)
            } else {
                pendingGeo = Pair(origin, callback)
                requestPermissions(
                    arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION),
                    REQ_GEO
                )
            }
        }

        /** Die Web-App öffnet eine Dateiauswahl (<input type="file">). */
        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams
        ): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            val types = params.acceptTypes.flatMap { it.split(",") }.map { it.trim() }.filter { it.contains("/") }

            // <input capture>: direkt die Kamera öffnen
            if (params.isCaptureEnabled && types.any { it.startsWith("image/") }) {
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    if (openCamera()) return true
                } else {
                    requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA_PERMISSION)
                    return true
                }
            }

            val pick = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
            when {
                types.isEmpty() -> pick.type = "*/*"
                types.size == 1 -> pick.type = types[0]
                else -> {
                    pick.type = "*/*"
                    pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                }
            }
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            return try {
                startActivityForResult(Intent.createChooser(pick, getString(R.string.chooser_title)), REQ_FILE)
                true
            } catch (e: ActivityNotFoundException) {
                fileCallback = null
                callback.onReceiveValue(null)
                Toast.makeText(this@MainActivity, R.string.open_failed, Toast.LENGTH_LONG).show()
                true
            }
        }

        // Videos im Vollbild
        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (fullscreenView != null) {
                callback.onCustomViewHidden()
                return
            }
            fullscreenView = view
            fullscreenCallback = callback
            view.setBackgroundColor(Color.BLACK)
            root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            web.visibility = View.GONE
        }

        override fun onHideCustomView() {
            val v = fullscreenView ?: return
            root.removeView(v)
            fullscreenView = null
            web.visibility = View.VISIBLE
            fullscreenCallback?.onCustomViewHidden()
            fullscreenCallback = null
        }
    }

    /** Öffnet den in einer Benachrichtigung angetippten Chat, sobald die Web-App geladen ist. */
    private fun deliverPendingChat() {
        if (!pageReady || pendingChatId <= 0) return
        web.evaluateJavascript("window.FunkkreisApp && FunkkreisApp.openChat($pendingChatId);", null)
        pendingChatId = 0
    }

    private fun openExternal(uri: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Toast.makeText(this, R.string.open_failed, Toast.LENGTH_LONG).show()
        }
    }

    // ------------------------------------------------------------------
    // Kamera, Dateiauswahl, Downloads
    // ------------------------------------------------------------------

    private fun openCamera(): Boolean {
        return try {
            val dir = File(cacheDir, "camera").apply { mkdirs() }
            val file = File(dir, "foto_" + System.currentTimeMillis() + ".jpg")
            val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
            cameraFile = file
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, uri)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            startActivityForResult(intent, REQ_CAMERA)
            true
        } catch (e: Exception) {
            cameraFile = null
            false
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_INSTALL_PERMISSION) {
            // Zurück aus den Einstellungen "Unbekannte Apps installieren"
            val file = pendingInstall
            pendingInstall = null
            if (file != null && file.exists()) {
                if (packageManager.canRequestPackageInstalls()) launchInstaller(file)
                else reportUpdate("error", "Ohne diese Erlaubnis kann sich die App nicht aktualisieren.")
            }
            return
        }
        val callback = fileCallback ?: return
        fileCallback = null
        when (requestCode) {
            REQ_FILE -> {
                var result: Array<Uri>? = null
                if (resultCode == RESULT_OK && data != null) {
                    val clip = data.clipData
                    result = when {
                        clip != null && clip.itemCount > 0 -> Array(clip.itemCount) { clip.getItemAt(it).uri }
                        data.data != null -> arrayOf(data.data!!)
                        else -> null
                    }
                }
                callback.onReceiveValue(result)
            }

            REQ_CAMERA -> {
                val file = cameraFile
                cameraFile = null
                if (resultCode == RESULT_OK && file != null && file.length() > 0) {
                    callback.onReceiveValue(arrayOf(FileProvider.getUriForFile(this, "$packageName.files", file)))
                } else {
                    file?.delete()
                    callback.onReceiveValue(null)
                }
            }

            else -> callback.onReceiveValue(null)
        }
    }

    private fun download(url: String, userAgent: String?, contentDisposition: String?, mimeType: String?) {
        if (!isServerUrl(url)) {
            openExternal(Uri.parse(url))
            return
        }
        val start = {
            try {
                val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
                val request = DownloadManager.Request(Uri.parse(url))
                    .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                    .addRequestHeader("User-Agent", userAgent ?: "")
                    .setTitle(name)
                    .setMimeType(mimeType)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                (getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
                Toast.makeText(this, R.string.download_started, Toast.LENGTH_SHORT).show()
            } catch (e: Exception) {
                Toast.makeText(this, R.string.open_failed, Toast.LENGTH_LONG).show()
            }
        }
        if (Build.VERSION.SDK_INT < 29 && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingDownload = start
            requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), REQ_STORAGE)
        } else {
            start()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val granted = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
        when (requestCode) {
            REQ_MEDIA -> {
                val request = pendingMediaRequest ?: return
                pendingMediaRequest = null
                if (granted) {
                    request.grant(request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    }.toTypedArray())
                } else {
                    request.deny()
                }
            }

            REQ_GEO -> {
                val geo = pendingGeo ?: return
                pendingGeo = null
                val any = grantResults.any { it == PackageManager.PERMISSION_GRANTED }
                geo.second.invoke(geo.first, any, false)
            }

            REQ_CAMERA_PERMISSION -> {
                if (!granted || !openCamera()) {
                    fileCallback?.onReceiveValue(null)
                    fileCallback = null
                }
            }

            REQ_STORAGE -> {
                val start = pendingDownload
                pendingDownload = null
                if (granted) start?.invoke()
            }
        }
    }

    // ------------------------------------------------------------------
    // Aktualisierung der App vom eigenen Server
    // ------------------------------------------------------------------

    /** Meldet den Stand der Aktualisierung an die Web-App (Fortschritt, Fehler …). */
    private fun reportUpdate(kind: String, value: String) {
        runOnUiThread {
            web.evaluateJavascript(
                "window.FunkkreisApp && FunkkreisApp.onUpdate && FunkkreisApp.onUpdate(${JSONObject.quote(kind)}, ${JSONObject.quote(value)});",
                null
            )
        }
    }

    /**
     * Lädt die neue APK vom eingestellten Server, prüft sie und startet die Installation.
     * Android selbst stellt zusätzlich sicher, dass die neue Version mit demselben
     * Schlüssel signiert ist wie die installierte – sonst lehnt es die Installation ab.
     */
    fun startUpdate(url: String, sha256: String) {
        if (updating) return
        val full = when {
            url.startsWith("https://") -> url
            url.contains("://") -> ""
            else -> prefs.serverUrl + url.trimStart('/')
        }
        if (!isServerUrl(full)) {
            reportUpdate("error", "Die Aktualisierung liegt nicht auf dem eingestellten Server.")
            return
        }
        updating = true
        Thread {
            var error: String? = null
            val dir = File(cacheDir, "update").apply { mkdirs() }
            val file = File(dir, "funkkreis.apk")
            try {
                val conn = URL(full).openConnection() as HttpURLConnection
                conn.connectTimeout = 15000
                conn.readTimeout = 30000
                try {
                    if (conn.responseCode != 200) throw IOException("HTTP " + conn.responseCode)
                    val total = conn.contentLengthLong
                    val digest = MessageDigest.getInstance("SHA-256")
                    conn.inputStream.use { input ->
                        file.outputStream().use { out ->
                            val buf = ByteArray(65536)
                            var done = 0L
                            var lastPercent = -1
                            while (true) {
                                val n = input.read(buf)
                                if (n < 0) break
                                out.write(buf, 0, n)
                                digest.update(buf, 0, n)
                                done += n
                                if (total > 0) {
                                    val percent = (done * 100 / total).toInt()
                                    if (percent != lastPercent) {
                                        lastPercent = percent
                                        reportUpdate("progress", percent.toString())
                                    }
                                }
                            }
                        }
                    }
                    val hex = digest.digest().joinToString("") { "%02x".format(it) }
                    if (sha256.isNotEmpty() && !hex.equals(sha256, ignoreCase = true)) {
                        throw IOException("Prüfsumme stimmt nicht")
                    }
                } finally {
                    conn.disconnect()
                }
                // Ist es wirklich diese App, und ist die Version neuer?
                val info = packageManager.getPackageArchiveInfo(file.absolutePath, 0)
                val code = when {
                    info == null -> -1L
                    Build.VERSION.SDK_INT >= 28 -> info.longVersionCode
                    else -> @Suppress("DEPRECATION") info.versionCode.toLong()
                }
                if (info == null || info.packageName != packageName) {
                    error = "Die Datei auf dem Server ist keine Funkkreis-App."
                } else if (code <= BuildConfig.VERSION_CODE.toLong()) {
                    error = "Die Version auf dem Server ist nicht neuer als die installierte."
                }
            } catch (e: Exception) {
                error = "Der Download ist fehlgeschlagen. Bitte Verbindung prüfen und erneut versuchen."
            }
            val failure = error
            runOnUiThread {
                updating = false
                if (failure != null) {
                    file.delete()
                    reportUpdate("error", failure)
                } else {
                    launchInstaller(file)
                }
            }
        }.start()
    }

    /** Übergibt die geladene APK an Android zur Installation. */
    private fun launchInstaller(file: File) {
        if (!packageManager.canRequestPackageInstalls()) {
            // Einmalig muss der Benutzer erlauben, dass Funkkreis Apps installieren darf
            pendingInstall = file
            reportUpdate("permission", "")
            try {
                startActivityForResult(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")),
                    REQ_INSTALL_PERMISSION
                )
            } catch (e: Exception) {
                pendingInstall = null
                reportUpdate("error", "Bitte in den Android-Einstellungen erlauben, dass Funkkreis Apps installieren darf.")
            }
            return
        }
        try {
            val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
            reportUpdate("installing", "")
        } catch (e: Exception) {
            reportUpdate("error", "Die Installation konnte nicht gestartet werden.")
        }
    }

    // ------------------------------------------------------------------
    // Von der Brücke (Bridge) aufgerufen
    // ------------------------------------------------------------------

    /** Prüft im Hintergrund, ob unter der Adresse ein Funkkreis-Server antwortet, und übernimmt sie dann. */
    fun connectServer(input: String) {
        val url = normalizeUrl(input)
        if (url == null) {
            reportConnect(false, "Bitte eine gültige Adresse eingeben, z. B. chat.example.de")
            return
        }
        Thread {
            var ok = false
            var base: String = url
            var message = "Unter dieser Adresse wurde kein Funkkreis-Server gefunden."
            try {
                val conn = URL(url + PING).openConnection() as HttpURLConnection
                conn.connectTimeout = 10000
                conn.readTimeout = 10000
                conn.setRequestProperty("Accept", "application/json")
                try {
                    if (conn.responseCode == 200) {
                        val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                        ok = json.optString("app") == "funkkreis"
                        // Hat der Server umgeleitet (z. B. auf "www."), die endgültige Adresse merken
                        val finalUrl = conn.url.toString()
                        if (finalUrl.startsWith("https://") && finalUrl.endsWith(PING)) base = finalUrl.removeSuffix(PING)
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: javax.net.ssl.SSLException) {
                message = "Die sichere Verbindung (HTTPS) ist fehlgeschlagen. Bitte das Zertifikat des Servers prüfen."
            } catch (e: Exception) {
                message = "Der Server ist nicht erreichbar. Bitte Adresse und Internetverbindung prüfen."
            }
            runOnUiThread {
                if (ok) {
                    prefs.serverUrl = base
                    prefs.cursor = 0L
                    loadStart()
                } else {
                    reportConnect(false, message)
                }
            }
        }.start()
    }

    private fun reportConnect(ok: Boolean, message: String) {
        runOnUiThread {
            web.evaluateJavascript("window.onConnectResult && onConnectResult($ok, ${JSONObject.quote(message)});", null)
        }
    }

    /** Server-Adresse vergessen: abmelden, Daten der Web-Ansicht löschen, Einrichtung zeigen. */
    fun resetServer() {
        PushService.stop(this)
        prefs.loggedIn = false
        prefs.userId = 0
        prefs.cursor = 0L
        prefs.serverUrl = ""
        CookieManager.getInstance().removeAllCookies(null)
        WebStorage.getInstance().deleteAllData()
        loadStart()
    }

    fun onSessionChanged(loggedIn: Boolean, userId: Int) {
        val was = prefs.loggedIn
        prefs.loggedIn = loggedIn
        prefs.userId = userId
        CookieManager.getInstance().flush()
        if (loggedIn) {
            if (!was) prefs.cursor = 0L
            if (Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
            }
            PushService.start(this)
        } else {
            PushService.stop(this)
            Notifier.cancelAllButStatus(this)
        }
    }

    fun applyTheme(dark: Boolean, color: String) {
        val c = try {
            Color.parseColor(color.trim())
        } catch (e: Exception) {
            return
        }
        window.statusBarColor = c
        window.navigationBarColor = c
        web.setBackgroundColor(c)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
    }

    fun keepScreenOn(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else if (!AppState.inCall) window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    fun setCallActive(on: Boolean) {
        AppState.inCall = on
        if (on) {
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice()
        }
    }

    /** Ton eines Anrufs über den Lautsprecher (true) oder den Hörer am Ohr (false) ausgeben. */
    fun setSpeaker(on: Boolean) {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                val wanted = if (on) AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                val device = am.availableCommunicationDevices.firstOrNull { it.type == wanted }
                if (device != null) am.setCommunicationDevice(device)
            } else {
                @Suppress("DEPRECATION")
                am.isSpeakerphoneOn = on
            }
        } catch (e: Exception) {
            // Gerät unterstützt die Umschaltung nicht
        }
    }

    @SuppressLint("BatteryLife")
    fun openBatterySettings() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        try {
            if (!pm.isIgnoringBatteryOptimizations(packageName)) {
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            } else {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        } catch (e: Exception) {
            openAppSettings()
        }
    }

    fun openNotificationSettings() {
        try {
            startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        } catch (e: Exception) {
            openAppSettings()
        }
    }

    private fun openAppSettings() {
        try {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        } catch (e: Exception) {
            Toast.makeText(this, R.string.open_failed, Toast.LENGTH_LONG).show()
        }
    }

    companion object {
        const val EXTRA_CHAT = "chat_id"
        private const val SETUP_PAGE = "file:///android_asset/setup.html"
        private const val OFFLINE_PAGE = "file:///android_asset/offline.html"
        private const val PING = "api/?a=sys.ping"

        private const val REQ_FILE = 10
        private const val REQ_CAMERA = 11
        private const val REQ_MEDIA = 20
        private const val REQ_GEO = 21
        private const val REQ_CAMERA_PERMISSION = 22
        private const val REQ_STORAGE = 23
        private const val REQ_NOTIFY = 24
        private const val REQ_INSTALL_PERMISSION = 25

        /**
         * Bringt eine eingegebene Adresse in Form: "https://…/" (mit Schrägstrich am Ende).
         * Unverschlüsselte Adressen (http://) werden nicht akzeptiert.
         */
        fun normalizeUrl(input: String): String? {
            var u = input.trim()
            if (u.isEmpty()) return null
            if (u.startsWith("http://", ignoreCase = true)) return null
            if (!u.startsWith("https://", ignoreCase = true)) u = "https://$u"
            u = u.substringBefore('#').substringBefore('?')
            if (u.endsWith("index.php")) u = u.removeSuffix("index.php")
            if (!u.endsWith("/")) u += "/"
            val uri = Uri.parse(u)
            if (uri.host.isNullOrEmpty() || !uri.host!!.contains('.') && uri.host != "localhost") return null
            return u
        }
    }
}
