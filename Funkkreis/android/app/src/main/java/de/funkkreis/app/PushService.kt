package de.funkkreis.app

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.ToneGenerator
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.webkit.CookieManager
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Hintergrunddienst: hält eine Verbindung zum eigenen Server offen, auch wenn
 * die App nicht sichtbar ist, und zeigt dann Benachrichtigungen an.
 *
 * Er nutzt dieselbe Abfrage wie die Web-Ansicht (api/?a=sys.poll, hier mit
 * native=1) und dieselbe Anmeldung (das Sitzungs-Cookie der Web-Ansicht).
 * Google-Dienste (Firebase) werden nicht benötigt.
 *
 * Solange die App sichtbar ist, tut der Dienst nichts – dann erledigt die
 * Web-Ansicht alles selbst.
 */
class PushService : Service() {

    private lateinit var prefs: Prefs
    private lateinit var cookies: CookieManager
    private val main = Handler(Looper.getMainLooper())

    @Volatile
    private var running = false
    private var worker: Thread? = null

    @Volatile
    private var connection: HttpURLConnection? = null

    // Zuletzt gemeldete Nachricht je Chat (um Benachrichtigungen zu entfernen, sobald woanders gelesen wurde)
    private val lastNotified = HashMap<Int, Long>()

    // Funksprüche, um die sich der Dienst kümmert
    private class Ptt(val chatId: Int) {
        var claimed = false
        var ended = false
        var cancelled = false
    }

    private val ptts = HashMap<Int, Ptt>()
    private val playQueue = ArrayDeque<Int>()
    private var player: MediaPlayer? = null
    private var playLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        cookies = CookieManager.getInstance()
        Notifier.createChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        goForeground()
        if (!prefs.loggedIn || prefs.serverUrl.isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (worker?.isAlive != true) {
            running = true
            worker = Thread({ loop() }, "funkkreis-poll").also { it.start() }
        }
        return START_STICKY
    }

    private fun goForeground() {
        val n = Notifier.status(this, true)
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(Notifier.ID_STATUS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(Notifier.ID_STATUS, n)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Dienst konnte nicht in den Vordergrund", e)
        }
    }

    override fun onDestroy() {
        running = false
        worker?.interrupt()
        Thread { connection?.disconnect() }.start()
        main.removeCallbacksAndMessages(null)
        stopPlayer()
        super.onDestroy()
    }

    // ------------------------------------------------------------------
    // Abfrage-Schleife (eigener Thread)
    // ------------------------------------------------------------------

    private fun loop() {
        var backoff = 3000L
        var failures = 0
        var online = true
        while (running) {
            try {
                if (!pollOnce()) {
                    // abgemeldet -> Dienst beenden
                    prefs.loggedIn = false
                    main.post { stopSelf() }
                    return
                }
                backoff = 3000L
                failures = 0
                if (!online) {
                    online = true
                    Notifier.updateStatus(this, true)
                }
            } catch (e: InterruptedException) {
                return
            } catch (e: Exception) {
                if (!running) return
                failures++
                if (online && failures >= 3) {
                    online = false
                    Notifier.updateStatus(this, false)
                }
                try {
                    Thread.sleep(backoff)
                } catch (ie: InterruptedException) {
                    return
                }
                backoff = minOf(60000L, backoff * 2)
            }
        }
    }

    /** Eine Abfrage. Rückgabe false = Sitzung ungültig (abgemeldet). */
    @Throws(IOException::class, InterruptedException::class)
    private fun pollOnce(): Boolean {
        val base = prefs.serverUrl
        val cookie = cookies.getCookie(base) ?: ""
        if (!cookie.contains("fk_session=")) return false

        val started = System.currentTimeMillis()
        val conn = URL(base + "api/?a=sys.poll&native=1&since=" + prefs.cursor).openConnection() as HttpURLConnection
        connection = conn
        try {
            conn.connectTimeout = 15000
            conn.readTimeout = 80000
            conn.setRequestProperty("Cookie", cookie)
            conn.setRequestProperty("X-Requested-With", "FunkkreisNative")
            conn.setRequestProperty("Accept", "application/json")
            val code = conn.responseCode
            if (code == 401) return false
            if (code != 200) throw IOException("HTTP $code")
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body.trim())
            val events = json.optJSONArray("events") ?: JSONArray()
            for (i in 0 until events.length()) {
                val e = events.getJSONObject(i)
                main.post { handle(e) }
            }
            prefs.cursor = json.optLong("cursor", prefs.cursor)
            // Server im Kurz-Polling-Modus (antwortet sofort): nicht pausenlos fragen
            if (events.length() == 0 && System.currentTimeMillis() - started < 1500) Thread.sleep(4000)
            return true
        } finally {
            connection = null
            conn.disconnect()
        }
    }

    // ------------------------------------------------------------------
    // Ereignisse verarbeiten (Haupt-Thread)
    // ------------------------------------------------------------------

    private fun handle(e: JSONObject) {
        val type = e.optString("type")
        val data = e.optJSONObject("data") ?: JSONObject()
        val notify = e.optJSONObject("notify")
        val visible = AppState.activityVisible

        when (type) {
            "message" -> {
                if (visible || notify == null) return
                val msg = data.optJSONObject("message") ?: return
                val chatId = notify.optInt("chat_id")
                if (notify.optBoolean("silent")) return
                // Funkspruch, der gerade (live oder gleich vom Dienst) zu hören ist: ohne zusätzlichen Ton
                val fileId = msg.optJSONObject("file")?.optInt("id") ?: 0
                val quiet = notify.optBoolean("ptt") && AppState.isClaimed(fileId.toString())
                lastNotified[chatId] = msg.optLong("id")
                Notifier.message(this, chatId, notify.optString("title"), notify.optString("text"), quiet)
            }

            "receipt" -> {
                // Auf einem anderen Gerät gelesen -> Benachrichtigung hier entfernen
                if (data.optInt("user_id") != prefs.userId) return
                val chatId = data.optInt("chat_id")
                val last = lastNotified[chatId] ?: return
                if (data.optLong("read") >= last) {
                    lastNotified.remove(chatId)
                    Notifier.cancelChat(this, chatId)
                }
            }

            "ptt_start" -> {
                if (visible || notify == null || notify.optBoolean("silent")) return
                val fileId = data.optInt("file_id")
                val ptt = Ptt(notify.optInt("chat_id"))
                ptts[fileId] = ptt
                if (ptts.size > 20) ptts.remove(ptts.keys.first())
                // Kurz warten: Läuft die Web-Ansicht noch im Hintergrund, spielt sie den Funkspruch live
                // und meldet das über claimPtt(). Sonst übernimmt der Dienst.
                main.postDelayed({
                    if (AppState.activityVisible || !AppState.claimForService(fileId.toString())) {
                        ptts.remove(fileId)
                        return@postDelayed
                    }
                    ptt.claimed = true
                    beep(ToneGenerator.TONE_PROP_ACK)
                    Notifier.funk(this, ptt.chatId, notify.optString("title"), notify.optString("text"))
                    if (ptt.ended && !ptt.cancelled) enqueuePlay(fileId)
                }, 1200)
            }

            "ptt_end" -> {
                val fileId = data.optInt("file_id")
                val ptt = ptts[fileId] ?: return
                ptt.ended = true
                ptt.cancelled = data.optBoolean("cancelled")
                if (ptt.cancelled) Notifier.cancelFunk(this)
                if (ptt.claimed && !ptt.cancelled) enqueuePlay(fileId)
            }

            "call_invite" -> {
                if (visible || notify == null) return
                Notifier.call(this, notify.optInt("chat_id"), notify.optString("title"), notify.optString("text"))
            }

            "call_end", "call_taken" -> Notifier.cancelCall(this)
        }
    }

    // ------------------------------------------------------------------
    // Funksprüche abspielen, wenn die Web-Ansicht nicht läuft
    // ------------------------------------------------------------------

    private fun beep(tone: Int) {
        try {
            val tg = ToneGenerator(AudioManager.STREAM_MUSIC, 85)
            tg.startTone(tone, 300)
            main.postDelayed({ tg.release() }, 700)
        } catch (e: Exception) {
            Log.w(TAG, "Signalton", e)
        }
    }

    private fun enqueuePlay(fileId: Int) {
        ptts.remove(fileId)
        if (AppState.activityVisible || AppState.inCall) return
        playQueue.addLast(fileId)
        if (player == null) playNext()
    }

    private fun playNext() {
        val fileId = playQueue.removeFirstOrNull()
        if (fileId == null) {
            stopPlayer()
            Notifier.cancelFunk(this)
            return
        }
        val base = prefs.serverUrl
        val cookie = cookies.getCookie(base) ?: ""
        if (playLock == null) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            playLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "funkkreis:funk")
        }
        try {
            playLock?.acquire(200_000L)
            val mp = MediaPlayer()
            player = mp
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            mp.setDataSource(this, Uri.parse(base + "api/?a=files.get&id=" + fileId), mapOf("Cookie" to cookie))
            mp.setOnPreparedListener { it.start() }
            mp.setOnCompletionListener {
                releasePlayer()
                beep(ToneGenerator.TONE_PROP_PROMPT)
                playNext()
            }
            mp.setOnErrorListener { _, what, extra ->
                Log.w(TAG, "Wiedergabe fehlgeschlagen: $what/$extra")
                releasePlayer()
                playNext()
                true
            }
            mp.prepareAsync()
        } catch (e: Exception) {
            Log.w(TAG, "Wiedergabe", e)
            releasePlayer()
            playNext()
        }
    }

    private fun releasePlayer() {
        try {
            player?.release()
        } catch (e: Exception) {
            // schon freigegeben
        }
        player = null
        try {
            if (playLock?.isHeld == true) playLock?.release()
        } catch (e: Exception) {
            // schon freigegeben
        }
    }

    private fun stopPlayer() {
        playQueue.clear()
        releasePlayer()
    }

    companion object {
        private const val TAG = "Funkkreis"

        fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, PushService::class.java))
            } catch (e: Exception) {
                // Android erlaubt den Start aus dem Hintergrund nicht immer; beim nächsten Öffnen klappt es.
                Log.w(TAG, "Dienst nicht gestartet", e)
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, PushService::class.java))
        }
    }
}
