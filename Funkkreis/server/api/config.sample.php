<?php
/**
 * Funkkreis – Konfiguration
 *
 * Diese Datei nach "config.php" kopieren und die Zugangsdaten eintragen.
 * Die Tabellen (Präfix "fk_") werden beim ersten Aufruf automatisch angelegt.
 */
return [
    // --- MySQL-Zugang -------------------------------------------------------
    'db' => [
        'host' => 'localhost',
        'port' => 3306,
        'name' => 'funkkreis',
        'user' => 'funkkreis',
        'pass' => '',
    ],

    // Name der App (Titelzeile, Login-Seite)
    'app_name' => 'Funkkreis',

    // Ablageort für hochgeladene Dateien. Am sichersten ist ein Ordner
    // AUSSERHALB des Web-Verzeichnisses, z. B. '/var/www/funkkreis-daten'.
    'storage_dir' => __DIR__ . '/../storage',

    // Maximale Dateigröße pro Upload in MB (Hochladen erfolgt in kleinen
    // Stücken, upload_max_filesize der php.ini spielt daher keine Rolle).
    'max_upload_mb' => 200,

    // --- Echtzeit -----------------------------------------------------------
    // Long-Polling: Jede geöffnete App hält eine Anfrage bis zu so vielen
    // Sekunden offen (belegt in der Zeit einen PHP-Prozess).
    // 0 = kurzes Polling (für Hoster mit sehr wenigen PHP-Prozessen); dann
    // fragt die App alle "short_poll_ms" Millisekunden nach Neuigkeiten.
    'poll_timeout'     => 25,
    'poll_interval_ms' => 300,
    'short_poll_ms'    => 2500,

    // --- Anrufe (WebRTC) ----------------------------------------------------
    // STUN hilft zwei Geräten, sich direkt zu finden. Für schwierige Netze
    // (manche Mobilfunk-/Firmennetze) zusätzlich einen eigenen TURN-Server
    // (z. B. coturn) eintragen:
    //   ['urls' => 'turn:turn.example.de:3478', 'username' => '...', 'credential' => '...']
    // Leeres Array = Anrufe funktionieren nur im selben Netz (LAN/VPN).
    'ice_servers' => [
        ['urls' => 'stun:stun.cloudflare.com:3478'],
    ],

    // Höchstzahl der Teilnehmer eines Gruppenanrufs. Jedes Gerät ist dabei direkt
    // mit jedem anderen verbunden; mehr als 8 überfordern viele Handys.
    'call_max_participants' => 8,

    // --- Benachrichtigungen im Browser / auf dem iPhone (Web-Push) --------------
    // Funktioniert ohne weitere Einrichtung, sofern PHP die Erweiterungen
    // "openssl" und "curl" hat. Optional: Kontaktadresse, die den Zustelldiensten
    // von Apple/Google/Mozilla genannt wird, z. B. 'mailto:admin@example.de'.
    // Leer = die Adresse dieser Installation.
    'push_contact' => '',

    // Wie lange eine Anmeldung auf einem Gerät gültig bleibt (Tage)
    'session_days' => 180,

    // Maximale Dauer eines Funkspruchs / einer Sprachnachricht in Sekunden
    'ptt_max_seconds'   => 120,
    'voice_max_seconds' => 600,

    // true = ausführliche Fehlermeldungen (nur zum Testen einschalten!)
    'debug' => false,
];
