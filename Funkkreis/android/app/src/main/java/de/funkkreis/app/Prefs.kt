package de.funkkreis.app

import android.content.Context

/** Kleine Ablage für Einstellungen der App: Server-Adresse, Anmeldestatus, Lesezeiger. */
class Prefs(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("funkkreis", Context.MODE_PRIVATE)

    /** Adresse des Servers, immer mit "https://" am Anfang und "/" am Ende. Leer = noch nicht eingerichtet. */
    var serverUrl: String
        get() = sp.getString("server_url", "") ?: ""
        set(v) = sp.edit().putString("server_url", v).apply()

    /** Ist in der Web-Ansicht jemand angemeldet? Nur dann läuft der Hintergrunddienst. */
    var loggedIn: Boolean
        get() = sp.getBoolean("logged_in", false)
        set(v) = sp.edit().putBoolean("logged_in", v).apply()

    var userId: Int
        get() = sp.getInt("user_id", 0)
        set(v) = sp.edit().putInt("user_id", v).apply()

    /** ID des letzten Ereignisses, das der Hintergrunddienst verarbeitet hat. */
    var cursor: Long
        get() = sp.getLong("cursor", 0L)
        set(v) = sp.edit().putLong("cursor", v).apply()
}
