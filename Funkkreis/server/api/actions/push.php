<?php
/**
 * Funkkreis – Web-Push: Geräte an- und abmelden.
 * Die eigentliche Arbeit steckt in lib/notify.php.
 */

/** Ein Gerät meldet sich für Benachrichtigungen an (oder frischt seine Anmeldung auf). */
function api_push_subscribe(): array
{
    $me = require_user();
    if (!push_keys()) {
        fail('push_unsupported', 'Der Server unterstützt keine Push-Benachrichtigungen (PHP-Erweiterungen openssl und curl erforderlich).');
    }
    $in = input();
    $endpoint = str_in($in, 'endpoint', 1000);
    $p256dh = str_in($in, 'p256dh', 120);
    $auth = str_in($in, 'auth', 40);
    if (!push_endpoint_allowed($endpoint)) {
        fail('push_endpoint', 'Dieser Benachrichtigungsdienst wird nicht unterstützt.');
    }
    if (strlen(b64u_dec($p256dh)) !== 65 || strlen(b64u_dec($auth)) < 16) {
        fail('push_keys', 'Ungültige Anmeldedaten für Benachrichtigungen.');
    }
    $hash = hash('sha256', $endpoint);
    $now = now_ms();
    q(
        'INSERT INTO fk_push_subs (user_id, session_id, endpoint_hash, endpoint, p256dh, auth, visible_at, created_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), session_id = VALUES(session_id),
                                 p256dh = VALUES(p256dh), auth = VALUES(auth), visible_at = VALUES(visible_at)',
        [$me['id'], $me['session_id'], $hash, $endpoint, $p256dh, $auth, $now, $now]
    );
    // Höchstens ein Eintrag je Sitzung: ältere Anmeldungen desselben Geräts entfernen
    q('DELETE FROM fk_push_subs WHERE session_id = ? AND endpoint_hash <> ?', [$me['session_id'], $hash]);
    return ['ok' => true];
}

/** Benachrichtigungen für dieses Gerät abschalten. */
function api_push_unsubscribe(): array
{
    $me = require_user();
    q('DELETE FROM fk_push_subs WHERE session_id = ? AND user_id = ?', [$me['session_id'], $me['id']]);
    return ['ok' => true];
}
