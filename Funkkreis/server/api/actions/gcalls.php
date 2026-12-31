<?php
/**
 * Funkkreis – Gruppenanrufe: starten, beitreten, auflegen, Verbindungsdaten weiterreichen.
 * Die Hilfsfunktionen stehen in lib/gcall.php.
 */

/** Führt $fn aus, während für diesen Chat kein zweiter Aufruf dazwischenfunken kann. */
function gcall_locked(int $chatId, callable $fn)
{
    $lock = 'fk_gcall_' . substr(md5((string) (cfg('db')['name'] ?? '')), 0, 8) . '_' . $chatId;
    $locked = (int) val('SELECT GET_LOCK(?, 8)', [$lock]) === 1;
    try {
        return $fn();
    } finally {
        if ($locked) {
            q('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }
}

/** Trägt den Benutzer als Teilnehmer ein und meldet das den anderen. */
function gcall_add(array $c, array $me): array
{
    $callId = (int) $c['id'];
    $present = gcall_participants($callId);
    $max = max(2, (int) cfg('call_max_participants'));
    if (!in_array($me['id'], $present, true) && count($present) >= $max) {
        fail('full', 'Der Gruppenanruf ist voll (maximal ' . $max . ' Teilnehmer).', 409);
    }
    $now = now_ms();
    // Derselbe Benutzer auf einem anderen Gerät: dort endet die Teilnahme
    $old = row('SELECT session_id FROM fk_group_call_members WHERE call_id = ? AND user_id = ?', [$callId, $me['id']]);
    if ($old) {
        q('DELETE FROM fk_group_call_members WHERE call_id = ? AND user_id = ?', [$callId, $me['id']]);
        emit(array_merge($present, [$me['id']]), 'gcall_leave', ['call_id' => $callId, 'user_id' => $me['id'], 'replaced_by' => $me['session_id']]);
        $present = array_values(array_diff($present, [$me['id']]));
    }
    q(
        'INSERT INTO fk_group_call_members (call_id, user_id, session_id, joined_at, alive_at) VALUES (?,?,?,?,?)',
        [$callId, $me['id'], $me['session_id'], $now, $now]
    );
    q('UPDATE fk_group_calls SET max_count = GREATEST(max_count, ?) WHERE id = ?', [count($present) + 1, $callId]);
    emit($present, 'gcall_join', ['call_id' => $callId, 'user_id' => $me['id']]);
    // Auf den eigenen anderen Geräten nicht weiter klingeln
    emit([$me['id']], 'call_taken', ['call_id' => $callId, 'group' => true, 'session_id' => $me['session_id']]);
    gcall_broadcast($c);
    return [
        'call'   => gcall_payload(row('SELECT * FROM fk_group_calls WHERE id = ?', [$callId])),
        'others' => $present,                // mit diesen baut der Neue jeweils eine Verbindung auf
        'max'    => $max,
    ];
}

/** Gruppenanruf starten – oder dem laufenden Anruf dieser Gruppe beitreten. */
function api_gcalls_start(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_member($chatId, $me['id']);
    $chat = row('SELECT * FROM fk_chats WHERE id = ?', [$chatId]);
    if ($chat['type'] !== 'group') {
        fail('not_group', 'Gruppenanrufe gibt es nur in Gruppen.');
    }
    gcall_cleanup();
    return gcall_locked($chatId, function () use ($me, $chatId, $in) {
        $c = gcall_active($chatId);
        if ($c) {
            return gcall_add($c, $me);
        }
        $id = insert(
            "INSERT INTO fk_group_calls (chat_id, started_by, video, status, max_count, created_at) VALUES (?,?,?, 'active', 0, ?)",
            [$chatId, $me['id'], bool_in($in, 'video') ? 1 : 0, now_ms()]
        );
        $c = row('SELECT * FROM fk_group_calls WHERE id = ?', [$id]);
        $result = gcall_add($c, $me);
        // Bei allen anderen Mitgliedern klingeln lassen
        emit(array_diff(chat_member_ids($chatId), [$me['id']]), 'call_invite', ['call' => $result['call']]);
        return $result;
    });
}

function load_gcall(int $id, int $userId): array
{
    $c = row('SELECT * FROM fk_group_calls WHERE id = ?', [$id]);
    if (!$c || !member_of((int) $c['chat_id'], $userId)) {
        fail('call', 'Anruf nicht gefunden.', 404);
    }
    return $c;
}

/** Einem laufenden Gruppenanruf beitreten. */
function api_gcalls_join(): array
{
    $me = require_user();
    $c = load_gcall(int_in(input(), 'call_id'), $me['id']);
    gcall_cleanup();
    return gcall_locked((int) $c['chat_id'], function () use ($c, $me) {
        $fresh = row('SELECT * FROM fk_group_calls WHERE id = ?', [$c['id']]);
        if (!$fresh || $fresh['status'] !== 'active') {
            fail('gone', 'Der Gruppenanruf ist bereits beendet.', 410);
        }
        return gcall_add($fresh, $me);
    });
}

/** Auflegen. Der Anruf läuft für die anderen weiter; verlässt der Letzte ihn, endet er. */
function api_gcalls_leave(): array
{
    $me = require_user();
    $c = load_gcall(int_in(input(), 'call_id'), $me['id']);
    gcall_locked((int) $c['chat_id'], function () use ($c, $me) {
        gcall_remove($c, $me['id']);
    });
    return ['ok' => true];
}

/** Klingeln ablehnen: auf allen eigenen Geräten verstummt es, der Anruf läuft weiter. */
function api_gcalls_decline(): array
{
    $me = require_user();
    $c = load_gcall(int_in(input(), 'call_id'), $me['id']);
    emit([$me['id']], 'call_end', ['call_id' => (int) $c['id'], 'group' => true, 'reason' => 'declined', 'only_ring' => true]);
    return ['ok' => true];
}

/** Lebenszeichen (alle 20 s). Liefert die aktuelle Teilnehmerliste zum Abgleich. */
function api_gcalls_alive(): array
{
    $me = require_user();
    $c = load_gcall(int_in(input(), 'call_id'), $me['id']);
    $st = q(
        'UPDATE fk_group_call_members SET alive_at = ? WHERE call_id = ? AND user_id = ? AND session_id = ?',
        [now_ms(), $c['id'], $me['id'], $me['session_id']]
    );
    if ($c['status'] !== 'active' || !val('SELECT 1 FROM fk_group_call_members WHERE call_id = ? AND user_id = ? AND session_id = ?', [$c['id'], $me['id'], $me['session_id']])) {
        fail('gone', 'Du nimmst nicht mehr an diesem Anruf teil.', 410);
    }
    gcall_cleanup();
    return ['participants' => gcall_participants((int) $c['id'])];
}

/** Verbindungsdaten (SDP/ICE) oder Statusangaben an einen anderen Teilnehmer durchreichen. */
function api_gcalls_signal(): array
{
    $me = require_user();
    $in = input();
    $c = load_gcall(int_in($in, 'call_id'), $me['id']);
    $to = int_in($in, 'to');
    $data = $in['data'] ?? null;
    if (!is_array($data) || strlen(json_encode($data)) > 80000) {
        fail('signal', 'Ungültige Verbindungsdaten.');
    }
    $present = gcall_participants((int) $c['id']);
    if (!in_array($me['id'], $present, true)) {
        fail('gone', 'Du nimmst nicht mehr an diesem Anruf teil.', 410);
    }
    // to = 0: an alle anderen Teilnehmer (z. B. "Mikrofon aus")
    $targets = $to > 0 ? array_intersect([$to], $present) : array_diff($present, [$me['id']]);
    emit($targets, 'gcall_signal', ['call_id' => (int) $c['id'], 'from' => $me['id'], 'data' => $data]);
    return ['ok' => true];
}
