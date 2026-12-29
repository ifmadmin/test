package de.funkkreis.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Startet den Hintergrunddienst nach dem Einschalten des Geräts und nach einem App-Update. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val prefs = Prefs(context)
        if (prefs.loggedIn && prefs.serverUrl.isNotEmpty()) {
            PushService.start(context)
        }
    }
}
