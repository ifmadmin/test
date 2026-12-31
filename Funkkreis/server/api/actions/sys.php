<?php
/**
 * Funkkreis – Systemaktionen: Start der App, Echtzeit-Abfrage (Polling),
 * "schreibt gerade", Anwesenheit.
 */

/** Erreichbarkeitstest (wird auch von der Android-App bei der Einrichtung genutzt). */
function api_sys_ping(): array
{
    return [
        'ok'       => true,
        'app'      => 'funkkreis',
        'name'     => cfg('app_name'),
        'version'  => FK_VERSION,
        'has_users' => ((int) val('SELECT COUNT(*) FROM fk_users')) > 0,
    ];
}

/** Alles, was die App beim Start braucht. */
function api_sys_bootstrap(): array
{
    $me = require_user();
    maybe_cleanup();
    mark_all_delivered($me['id']);
    close_stale_calls();
    gcall_cleanup();

    $pending = row(
        "SELECT * FROM fk_calls WHERE callee_id = ? AND status = 'ringing' AND created_at > ? ORDER BY id DESC LIMIT 1",
        [$me['id'], now_ms() - 45000]
    );

    return [
        'me'         => user_payload($me),
        'session_id' => $me['session_id'],
        'users'      => users_payload(),
        'chats'      => chats_payload($me['id']),
        'online'     => online_user_ids(),
        'cursor'     => (int) val('SELECT COALESCE(MAX(id), 0) FROM fk_events'),
        'call'       => $pending ? call_payload($pending) : null,
        'gcalls'     => gcalls_for_user($me['id']),            // laufende Gruppenanrufe in meinen Gruppen
        'config'     => [
            'name'           => cfg('app_name'),
            'version'        => FK_VERSION,
            'max_upload'     => (int) cfg('max_upload_mb') * 1024 * 1024,
            'poll_timeout'   => (int) cfg('poll_timeout'),
            'short_poll_ms'  => (int) cfg('short_poll_ms'),
            'ice_servers'    => cfg('ice_servers'),
            'call_max'       => max(2, (int) cfg('call_max_participants')),
            'ptt_max'        => (int) cfg('ptt_max_seconds'),
            'voice_max'      => (int) cfg('voice_max_seconds'),
            'invite_code'    => $me['is_admin'] ? (string) setting('invite_code', '') : null,
            // Öffentlicher Schlüssel für Web-Push (null = vom Server nicht unterstützt)
            'push_key'       => ($k = push_keys()) ? $k['public'] : null,
            // Angaben zur abgelegten funkkreis.apk (für die Aktualisierung der Android-App)
            'app'            => apk_info(),
        ],
    ];
}

/**
 * Echtzeit-Abfrage (Long-Polling).
 *
 * Die App ruft  api/?a=sys.poll&since=<letzte Ereignis-ID>  auf. Die Anfrage
 * bleibt offen, bis ein neues Ereignis vorliegt oder "poll_timeout" Sekunden
 * um sind. Parameter:
 *   visible=1  App ist sichtbar -> Benutzer gilt als online
 *   native=1   Abfrage des Android-Hintergrunddienstes -> ergänzt Texte für
 *              Benachrichtigungen, setzt den Benutzer NICHT online
 */
function api_sys_poll(): void
{
    $me = require_user();
    $uid = $me['id'];
    $since = max(0, (int) ($_GET['since'] ?? 0));
    $native = !empty($_GET['native']);
    $visible = !empty($_GET['visible']) && !$native;
    $timeout = max(0, min(50, (int) cfg('poll_timeout')));
    $interval = max(100, min(2000, (int) cfg('poll_interval_ms'))) * 1000;

    // Die Sitzung wird nicht mehr gebraucht; lange Laufzeit erlauben
    @set_time_limit($timeout + 30);
    ignore_user_abort(false);

    // Anwesenheit aktualisieren
    if ($visible) {
        push_mark_visible($me['session_id'], true);     // dieses Gerät braucht gerade keine Push-Benachrichtigung
        $now = now_ms();
        if ($now - (int) $me['last_seen'] > 10000) {
            $wasOffline = $now - (int) $me['last_seen'] > FK_ONLINE_MS;
            q('UPDATE fk_users SET last_seen = ? WHERE id = ?', [$now, $uid]);
            if ($wasOffline) {
                emit(array_diff(all_user_ids(), [$uid]), 'presence', ['user_id' => $uid, 'online' => true, 'last_seen' => $now]);
            }
        }
    }

    // Gelegentlich Gruppenanrufe von Teilnehmern befreien, deren App sich nicht mehr meldet
    if (random_int(1, 8) === 1) {
        gcall_cleanup();
    }

    $maxId = (int) val('SELECT COALESCE(MAX(id), 0) FROM fk_events');
    if ($since === 0 || $since > $maxId) {
        // Erster Aufruf (oder Zähler passt nicht mehr): nur den aktuellen Stand melden
        json_out(['cursor' => $maxId, 'events' => [], 'online' => online_user_ids(), 'reset' => $since > $maxId]);
    }

    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Accel-Buffering: no');
    while (ob_get_level() > 0) {
        ob_end_flush();
    }

    $start = microtime(true);
    $lastBeat = $start;
    $lastSeenAt = $start;
    $events = [];
    $st = db()->prepare('SELECT id, type, payload FROM fk_events WHERE user_id = ? AND id > ? ORDER BY id LIMIT 200');
    while (true) {
        $st->execute([$uid, $since]);
        $events = $st->fetchAll();
        if ($events || (microtime(true) - $start) >= $timeout) {
            break;
        }
        usleep($interval);
        $t = microtime(true);
        // Alle 5 s ein Leerzeichen senden: so merkt PHP, wenn die App nicht mehr zuhört
        if ($t - $lastBeat >= 5) {
            echo ' ';
            @flush();
            $lastBeat = $t;
            if (connection_aborted()) {
                exit;
            }
        }
        // Während des Wartens online bleiben
        if ($visible && $t - $lastSeenAt >= 12) {
            q('UPDATE fk_users SET last_seen = ? WHERE id = ?', [now_ms(), $uid]);
            push_mark_visible($me['session_id'], true);
            $lastSeenAt = $t;
        }
    }

    $out = [];
    $cursor = $since;
    $delivered = [];
    foreach ($events as $e) {
        $cursor = (int) $e['id'];
        $payload = json_decode($e['payload'], true);
        if (!is_array($payload)) {
            continue;
        }
        if ($e['type'] === 'message' && isset($payload['message'])) {
            $msg = $payload['message'];
            if ((int) $msg['sender_id'] !== $uid) {
                $cid = (int) $msg['chat_id'];
                $delivered[$cid] = max($delivered[$cid] ?? 0, (int) $msg['id']);
            }
        }
        $out[] = ['id' => $cursor, 'type' => $e['type'], 'data' => $payload];
    }
    if ($delivered) {
        mark_delivered($uid, $delivered);
    }
    if ($native) {
        $out = add_notification_texts($out, $uid);
    }
    json_out(['cursor' => $cursor, 'events' => $out, 'online' => online_user_ids()]);
}

/** Welche Version der Android-App liegt auf dem Server? (Abfrage der App nach Aktualisierungen) */
function api_sys_app(): array
{
    require_user();
    return ['app' => apk_info()];
}

/** "schreibt gerade …" an die anderen Mitglieder melden. */
function api_sys_typing(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_member($chatId, $me['id']);
    $kind = str_in($in, 'kind', 8);
    if (!in_array($kind, ['text', 'audio', 'stop'], true)) {
        $kind = 'text';
    }
    emit(array_diff(chat_member_ids($chatId), [$me['id']]), 'typing', [
        'chat_id' => $chatId,
        'user_id' => $me['id'],
        'kind'    => $kind,
    ]);
    return ['ok' => true];
}

/** App wurde in den Hintergrund gelegt -> sofort als "offline" zeigen. */
function api_sys_away(): array
{
    $me = require_user();
    push_mark_visible($me['session_id'], false);        // ab jetzt wieder Push-Benachrichtigungen
    $now = now_ms();
    if ($now - (int) $me['last_seen'] <= FK_ONLINE_MS) {
        $seen = $now - FK_ONLINE_MS - 1000;
        q('UPDATE fk_users SET last_seen = ? WHERE id = ?', [$seen, $me['id']]);
        emit(array_diff(all_user_ids(), [$me['id']]), 'presence', ['user_id' => $me['id'], 'online' => false, 'last_seen' => $now]);
    }
    return ['ok' => true];
}
