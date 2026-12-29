package de.funkkreis.app

/**
 * Zustand, den sich Oberfläche (MainActivity) und Hintergrunddienst (PushService) teilen.
 */
object AppState {
    /** Ist die App gerade sichtbar? Dann kümmert sich die Web-Ansicht um alles. */
    @Volatile
    var activityVisible = false

    /** Läuft gerade ein Anruf? */
    @Volatile
    var inCall = false

    // Wer spielt einen Funkspruch ab: "web" (die Web-Ansicht, live) oder "service"
    // (der Hintergrunddienst, nach dem Ende). Wer zuerst fragt, bekommt ihn.
    private val claims = LinkedHashMap<String, String>()

    @Synchronized
    fun claimForWeb(fileId: String): Boolean = claim(fileId, "web")

    @Synchronized
    fun claimForService(fileId: String): Boolean = claim(fileId, "service")

    @Synchronized
    fun isClaimed(fileId: String): Boolean = claims.containsKey(fileId)

    private fun claim(fileId: String, who: String): Boolean {
        val owner = claims[fileId]
        if (owner != null) return owner == who
        if (claims.size > 50) claims.remove(claims.keys.first())
        claims[fileId] = who
        return true
    }
}
