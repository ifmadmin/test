<?php
/**
 * Funkkreis – Sprach- und Videoanrufe (WebRTC).
 *
 * Der Server vermittelt nur ("Signalisierung"): wer wen anruft, annehmen,
 * ablehnen, auflegen sowie der Austausch der Verbindungsdaten. Ton und Bild
 * laufen danach direkt zwischen den beiden Geräten.
 */

function load_call(int $id, int $userId): array
{
    $c = row('SELECT * FROM fk_calls WHERE id = ? AND (caller_id = ? OR callee_id = ?)', [$id, $userId, $userId]);
    if (!$c) {
        fail('call', 'Anruf nicht gefunden.', 404);
    }
    return $c;
}

/** Trägt den Anruf als Zeile in den Chat ein ("Verpasster Anruf", "Anruf, 3:12"). */
function log_call(array $c, string $status, int $duration): void
{
    post_message((int) $c['chat_id'], (int) $c['caller_id'], 'call', '', null, null, [
        'video'    => (bool) $c['video'],
        'status'   => $status,
        'duration' => $duration,
    ]);
}

/** Jemanden anrufen. */
function api_calls_invite(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_member($chatId, $me['id']);
    $chat = row('SELECT * FROM fk_chats WHERE id = ?', [$chatId]);
    if ($chat['type'] !== 'direct') {
        fail('group_call', 'Anrufe sind nur in Einzelchats möglich. In Gruppen gibt es den Funk.');
    }
    $callee = (int) val('SELECT user_id FROM fk_chat_members WHERE chat_id = ? AND user_id <> ?', [$chatId, $me['id']]);
    if (!$callee) {
        fail('callee', 'Du kannst dich nicht selbst anrufen.');
    }
    $u = user_by_id($callee);
    if (!$u || !$u['is_active']) {
        fail('callee', 'Dieser Kontakt ist nicht mehr erreichbar.');
    }
    close_stale_calls();

    // Eigene Altlasten (Anruf auf diesem Konto noch offen) beenden
    foreach (rows("SELECT * FROM fk_calls WHERE status IN ('ringing','active') AND (caller_id = ? OR callee_id = ?)", [$me['id'], $me['id']]) as $old) {
        end_call($old, $me['id']);
    }
    $busy = val(
        "SELECT COUNT(*) FROM fk_calls WHERE status IN ('ringing','active') AND (caller_id = ? OR callee_id = ?)",
        [$callee, $callee]
    );
    if ((int) $busy > 0) {
        fail('busy', 'Besetzt – der Kontakt ist gerade in einem anderen Gespräch.', 409);
    }
    $id = insert(
        "INSERT INTO fk_calls (chat_id, caller_id, callee_id, video, status, created_at) VALUES (?,?,?,?, 'ringing', ?)",
        [$chatId, $me['id'], $callee, bool_in($in, 'video') ? 1 : 0, now_ms()]
    );
    $call = call_payload(row('SELECT * FROM fk_calls WHERE id = ?', [$id]));
    emit([$callee], 'call_invite', ['call' => $call]);
    return ['call' => $call];
}

/** Anruf annehmen. */
function api_calls_accept(): array
{
    $me = require_user();
    $c = load_call(int_in(input(), 'call_id'), $me['id']);
    if ((int) $c['callee_id'] !== $me['id']) {
        fail('call', 'Anruf nicht gefunden.', 404);
    }
    $now = now_ms();
    $st = q("UPDATE fk_calls SET status = 'active', answered_at = ?, alive_at = ? WHERE id = ? AND status = 'ringing'", [$now, $now, $c['id']]);
    if ($st->rowCount() === 0) {
        fail('gone', 'Der Anruf wurde bereits beendet.', 410);
    }
    // Anrufer starten lassen; die eigenen anderen Geräte hören auf zu klingeln
    emit([(int) $c['caller_id']], 'call_accept', ['call_id' => (int) $c['id']]);
    emit([$me['id']], 'call_taken', ['call_id' => (int) $c['id'], 'session_id' => $me['session_id']]);
    return ['ok' => true];
}

/** Beendet einen Anruf je nach Zustand: ablehnen, abbrechen oder auflegen. */
function end_call(array $c, int $byUser): void
{
    $both = [(int) $c['caller_id'], (int) $c['callee_id']];
    $now = now_ms();
    if ($c['status'] === 'ringing') {
        $status = (int) $c['callee_id'] === $byUser ? 'declined' : 'missed';
        $st = q("UPDATE fk_calls SET status = ?, ended_at = ? WHERE id = ? AND status = 'ringing'", [$status, $now, $c['id']]);
        if ($st->rowCount() > 0) {
            emit($both, 'call_end', ['call_id' => (int) $c['id'], 'reason' => $status, 'by' => $byUser]);
            log_call($c, $status, 0);
        }
    } elseif ($c['status'] === 'active') {
        $st = q("UPDATE fk_calls SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'active'", [$now, $c['id']]);
        if ($st->rowCount() > 0) {
            emit($both, 'call_end', ['call_id' => (int) $c['id'], 'reason' => 'ended', 'by' => $byUser]);
            log_call($c, 'ended', max(0, $now - (int) $c['answered_at']));
        }
    }
}

/** Anruf ablehnen (Angerufener) oder beenden/abbrechen (beide). */
function api_calls_end(): array
{
    $me = require_user();
    end_call(load_call(int_in(input(), 'call_id'), $me['id']), $me['id']);
    return ['ok' => true];
}

/** Lebenszeichen während eines Gesprächs (alle 20 s), damit abgerissene Anrufe erkannt werden. */
function api_calls_alive(): array
{
    $me = require_user();
    $c = load_call(int_in(input(), 'call_id'), $me['id']);
    if ($c['status'] !== 'active') {
        fail('gone', 'Der Anruf wurde bereits beendet.', 410);
    }
    q('UPDATE fk_calls SET alive_at = ? WHERE id = ?', [now_ms(), $c['id']]);
    return ['ok' => true];
}

/** Verbindungsdaten (SDP/ICE) an die Gegenseite durchreichen. */
function api_calls_signal(): array
{
    $me = require_user();
    $in = input();
    $c = load_call(int_in($in, 'call_id'), $me['id']);
    if (!in_array($c['status'], ['ringing', 'active'], true)) {
        fail('gone', 'Der Anruf wurde bereits beendet.', 410);
    }
    $data = $in['data'] ?? null;
    if (!is_array($data) || strlen(json_encode($data)) > 60000) {
        fail('signal', 'Ungültige Verbindungsdaten.');
    }
    $peer = (int) $c['caller_id'] === $me['id'] ? (int) $c['callee_id'] : (int) $c['caller_id'];
    emit([$peer], 'call_signal', ['call_id' => (int) $c['id'], 'from' => $me['id'], 'data' => $data]);
    return ['ok' => true];
}
