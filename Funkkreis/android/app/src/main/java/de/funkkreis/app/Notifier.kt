package de.funkkreis.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/** Erzeugt alle Benachrichtigungen der App. */
object Notifier {
    private const val CH_STATUS = "status"
    private const val CH_MESSAGES = "messages"
    private const val CH_FUNK = "funk"
    private const val CH_CALLS = "calls"

    const val ID_STATUS = 1
    private const val ID_CALL = 2
    private const val ID_FUNK = 3
    private const val ID_CHAT_BASE = 1000

    // Letzte Zeilen je Chat, damit mehrere Nachrichten in einer Benachrichtigung stehen
    private val lines = HashMap<Int, ArrayList<String>>()

    fun createChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return

        nm.createNotificationChannel(
            NotificationChannel(CH_STATUS, ctx.getString(R.string.channel_status), NotificationManager.IMPORTANCE_MIN).apply {
                description = ctx.getString(R.string.channel_status_desc)
                setShowBadge(false)
            }
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_MESSAGES, ctx.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH).apply {
                description = ctx.getString(R.string.channel_messages_desc)
                enableVibration(true)
                enableLights(true)
            }
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_FUNK, ctx.getString(R.string.channel_funk), NotificationManager.IMPORTANCE_LOW).apply {
                description = ctx.getString(R.string.channel_funk_desc)
                setShowBadge(false)
            }
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_CALLS, ctx.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH).apply {
                description = ctx.getString(R.string.channel_calls_desc)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 600, 400, 600, 400, 600)
                setSound(
                    RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                )
            }
        )
    }

    /** Öffnet die App (und darin ggf. einen bestimmten Chat). */
    private fun openIntent(ctx: Context, chatId: Int): PendingIntent {
        val intent = Intent(ctx, MainActivity::class.java)
            .putExtra(MainActivity.EXTRA_CHAT, chatId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(ctx, chatId, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    @SuppressLint("MissingPermission")
    private fun show(ctx: Context, id: Int, n: Notification) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return
        try {
            NotificationManagerCompat.from(ctx).notify(id, n)
        } catch (e: SecurityException) {
            // Benachrichtigungen sind abgeschaltet
        }
    }

    /** Dauerhafter Hinweis des Hintergrunddienstes. */
    fun status(ctx: Context, connected: Boolean): Notification =
        NotificationCompat.Builder(ctx, CH_STATUS)
            .setSmallIcon(R.drawable.ic_stat_funk)
            .setContentTitle(ctx.getString(R.string.status_title))
            .setContentText(ctx.getString(if (connected) R.string.status_text else R.string.status_offline))
            .setOngoing(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(openIntent(ctx, 0))
            .build()

    fun updateStatus(ctx: Context, connected: Boolean) = show(ctx, ID_STATUS, status(ctx, connected))

    /** Neue Nachricht in einem Chat. */
    @Synchronized
    fun message(ctx: Context, chatId: Int, title: String, text: String, quiet: Boolean) {
        val list = lines.getOrPut(chatId) { ArrayList() }
        list.add(text)
        while (list.size > 6) list.removeAt(0)
        val style = NotificationCompat.InboxStyle().setBigContentTitle(title)
        list.forEach { style.addLine(it) }
        val b = NotificationCompat.Builder(ctx, CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_funk)
            .setColor(ContextCompat.getColor(ctx, R.color.brand))
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(style)
            .setNumber(list.size)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(openIntent(ctx, chatId))
        if (quiet) b.setSilent(true)
        show(ctx, ID_CHAT_BASE + chatId, b.build())
    }

    @Synchronized
    fun cancelChat(ctx: Context, chatId: Int) {
        lines.remove(chatId)
        NotificationManagerCompat.from(ctx).cancel(ID_CHAT_BASE + chatId)
    }

    /** Jemand funkt gerade (den Signalton spielt der Dienst selbst). */
    fun funk(ctx: Context, chatId: Int, title: String, text: String) {
        val n = NotificationCompat.Builder(ctx, CH_FUNK)
            .setSmallIcon(R.drawable.ic_stat_funk)
            .setColor(ContextCompat.getColor(ctx, R.color.funk))
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setTimeoutAfter(180_000)
            .setContentIntent(openIntent(ctx, chatId))
            .build()
        show(ctx, ID_FUNK, n)
    }

    fun cancelFunk(ctx: Context) = NotificationManagerCompat.from(ctx).cancel(ID_FUNK)

    /** Eingehender Anruf: klingelt und öffnet beim Antippen die App. */
    fun call(ctx: Context, chatId: Int, title: String, text: String) {
        val open = openIntent(ctx, chatId)
        val n = NotificationCompat.Builder(ctx, CH_CALLS)
            .setSmallIcon(R.drawable.ic_stat_funk)
            .setColor(ContextCompat.getColor(ctx, R.color.brand))
            .setContentTitle(title)
            .setContentText(text)
            .setSubText(ctx.getString(R.string.call_accept_hint))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            .setAutoCancel(true)
            .setTimeoutAfter(45_000)
            .setContentIntent(open)
            .setFullScreenIntent(open, true)
            .build()
        show(ctx, ID_CALL, n)
    }

    fun cancelCall(ctx: Context) = NotificationManagerCompat.from(ctx).cancel(ID_CALL)

    /** Die App wurde geöffnet: alles außer dem Dauerhinweis entfernen. */
    @Synchronized
    fun cancelAllButStatus(ctx: Context) {
        val nm = NotificationManagerCompat.from(ctx)
        lines.keys.toList().forEach { nm.cancel(ID_CHAT_BASE + it) }
        lines.clear()
        nm.cancel(ID_FUNK)
        nm.cancel(ID_CALL)
        // Auch Benachrichtigungen aus einer früheren Laufzeit der App erwischen
        val sys = ctx.getSystemService(NotificationManager::class.java) ?: return
        sys.activeNotifications.forEach { if (it.id != ID_STATUS) sys.cancel(it.id) }
    }
}
