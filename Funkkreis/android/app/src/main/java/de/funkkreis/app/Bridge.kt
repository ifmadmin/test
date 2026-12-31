package de.funkkreis.app

import android.os.Build
import android.webkit.JavascriptInterface

/**
 * Brücke zwischen der Web-Ansicht und Android.
 *
 * In JavaScript steht dieses Objekt als  window.FunkkreisNative  bereit,
 * z. B.  FunkkreisNative.keepScreenOn(true).
 * Aufrufe werden nur von Seiten des eingestellten Servers (und der
 * eingebauten Einrichtungsseite) angenommen.
 */
class Bridge(private val activity: MainActivity) {

    private fun trusted(): Boolean = activity.trustedPage

    /** Einrichtung: Server-Adresse prüfen und übernehmen. */
    @JavascriptInterface
    fun connect(url: String) {
        if (trusted()) activity.connectServer(url)
    }

    /** Server-Adresse vergessen und zur Einrichtung zurück. */
    @JavascriptInterface
    fun resetServer() {
        if (trusted()) activity.runOnUiThread { activity.resetServer() }
    }

    /** Seite neu laden (Knopf auf der „Keine Verbindung“-Seite). */
    @JavascriptInterface
    fun reload() {
        if (trusted()) activity.runOnUiThread { activity.loadStart() }
    }

    /** Die Web-App meldet: jemand ist an- bzw. abgemeldet -> Hintergrunddienst starten/stoppen. */
    @JavascriptInterface
    fun sessionChanged(loggedIn: Boolean, userId: Int) {
        if (trusted()) activity.runOnUiThread { activity.onSessionChanged(loggedIn, userId) }
    }

    /**
     * Die Web-App möchte einen Funkspruch live abspielen, während die App im
     * Hintergrund ist. true = sie darf; false = der Hintergrunddienst hat ihn schon.
     */
    @JavascriptInterface
    fun claimPtt(fileId: String): Boolean = trusted() && AppState.claimForWeb(fileId)

    /** Farbe von Status- und Navigationsleiste an das Design der Web-App anpassen. */
    @JavascriptInterface
    fun setTheme(dark: Boolean, color: String) {
        if (trusted()) activity.runOnUiThread { activity.applyTheme(dark, color) }
    }

    @JavascriptInterface
    fun keepScreenOn(on: Boolean) {
        if (trusted()) activity.runOnUiThread { activity.keepScreenOn(on) }
    }

    /** Ein Anruf läuft / ist beendet. */
    @JavascriptInterface
    fun callActive(on: Boolean) {
        if (trusted()) activity.runOnUiThread { activity.setCallActive(on) }
    }

    /** Lautsprecher (true) oder Hörer am Ohr (false) während eines Anrufs. */
    @JavascriptInterface
    fun setSpeaker(on: Boolean) {
        if (trusted()) activity.runOnUiThread { activity.setSpeaker(on) }
    }

    /** Zahl ungelesener Nachrichten (derzeit ohne Funktion, für spätere Erweiterungen). */
    @JavascriptInterface
    fun setUnread(count: Int) {
    }

    @JavascriptInterface
    fun deviceName(): String {
        val maker = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
        return if (Build.MODEL.startsWith(Build.MANUFACTURER, ignoreCase = true)) Build.MODEL else "$maker ${Build.MODEL}"
    }

    @JavascriptInterface
    fun appVersion(): String = BuildConfig.VERSION_NAME

    /** Fortlaufende Versionsnummer – damit erkennt die Web-App, ob auf dem Server eine neuere APK liegt. */
    @JavascriptInterface
    fun appVersionCode(): Int = BuildConfig.VERSION_CODE

    /**
     * Neue Version vom eigenen Server laden und installieren.
     * url: Adresse der APK (relativ zum Server), sha256: erwartete Prüfsumme (darf leer sein).
     */
    @JavascriptInterface
    fun installUpdate(url: String, sha256: String) {
        if (trusted()) activity.runOnUiThread { activity.startUpdate(url, sha256) }
    }

    @JavascriptInterface
    fun openBatterySettings() {
        if (trusted()) activity.runOnUiThread { activity.openBatterySettings() }
    }

    @JavascriptInterface
    fun openNotificationSettings() {
        if (trusted()) activity.runOnUiThread { activity.openNotificationSettings() }
    }
}
