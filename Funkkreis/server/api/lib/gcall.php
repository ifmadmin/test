<?php
/**
 * Funkkreis – Gruppenanrufe (Sprache und Video).
 *
 * Bei einem Gruppenanruf verbindet sich jedes Gerät direkt mit jedem anderen
 * Teilnehmer (WebRTC). Der Server führt nur Buch, wer gerade im Anruf ist,
 * lässt es bei den anderen klingeln und reicht die Verbindungsdaten weiter.
 *
 * Tabellen:  fk_group_calls         ein Eintrag je Anruf
 *            fk_group_call_members  wer gerade teilnimmt (Zeile weg = aufgelegt)
 */

const FK_GCALL_STALE_MS = 60000;    // so lange ohne Lebenszeichen -> Teilnehmer gilt als weg

/** Teilnehmer eines Gruppenanrufs (Benutzer-IDs in der Reihenfolge ihres Beitritts). */
function gcall_participants(int $callId): array
{
    return array_map('intval', array_column(
        rows('SELECT user_id FROM fk_group_call_members WHERE call_id = ? ORDER BY joined_at, user_id', [$callId]),
        'user_id'
    ));
}

/** So sieht ein Gruppenanruf für die App aus. */
function gcall_payload(array $c): array
{
    return [
        'id'           => (int) $c['id'],
        'chat_id'      => (int) $c['chat_id'],
        'caller_id'    => (int) $c['started_by'],
        'video'        => (bool) $c['video'],
        'group'        => true,
        'at'           => (int) $c['created_at'],
        'participants' => gcall_participants((int) $c['id']),
    ];
}

/** Laufender Gruppenanruf eines Chats (oder null). */
function gcall_active(int $chatId): ?array
{
    return row("SELECT * FROM fk_group_calls WHERE chat_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", [$chatId]);
}

/** Alle laufenden Gruppenanrufe in den Chats eines Benutzers. */
function gcalls_for_user(int $userId): array
{
    $list = rows(
        "SELECT g.* FROM fk_group_calls g JOIN fk_chat_members cm ON cm.chat_id = g.chat_id AND cm.user_id = ?
          WHERE g.status = 'active'",
        [$userId]
    );
    return array_map('gcall_payload', $list);
}

/** Meldet allen Mitgliedern des Chats den aktuellen Stand (wer ist drin, läuft der Anruf noch). */
function gcall_broadcast(array $c): void
{
    $fresh = row('SELECT * FROM fk_group_calls WHERE id = ?', [$c['id']]);
    if ($fresh && $fresh['status'] === 'active') {
        emit(chat_member_ids((int) $fresh['chat_id']), 'gcall_state', ['call' => gcall_payload($fresh)]);
    } else {
        emit(chat_member_ids((int) $c['chat_id']), 'gcall_state', ['chat_id' => (int) $c['chat_id'], 'call_id' => (int) $c['id'], 'ended' => true]);
    }
}

/**
 * Nimmt einen Teilnehmer aus dem Anruf. War er der letzte, wird der Anruf
 * beendet und im Chat vermerkt.
 */
function gcall_remove(array $c, int $userId): void
{
    $st = q('DELETE FROM fk_group_call_members WHERE call_id = ? AND user_id = ?', [$c['id'], $userId]);
    if ($st->rowCount() === 0) {
        return;
    }
    $left = gcall_participants((int) $c['id']);
    emit($left, 'gcall_leave', ['call_id' => (int) $c['id'], 'user_id' => $userId]);
    if (!$left) {
        gcall_end($c);
    } else {
        gcall_broadcast($c);
    }
}

/** Beendet einen Gruppenanruf und trägt ihn in den Chatverlauf ein. */
function gcall_end(array $c): void
{
    $now = now_ms();
    $st = q("UPDATE fk_group_calls SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'active'", [$now, $c['id']]);
    if ($st->rowCount() === 0) {
        return;
    }
    q('DELETE FROM fk_group_call_members WHERE call_id = ?', [$c['id']]);
    $c = row('SELECT * FROM fk_group_calls WHERE id = ?', [$c['id']]);
    $chatId = (int) $c['chat_id'];
    if (!val('SELECT 1 FROM fk_chats WHERE id = ?', [$chatId])) {
        return;                                   // Chat wurde inzwischen gelöscht
    }
    $members = chat_member_ids($chatId);
    // Klingeln überall beenden und den Stand melden
    emit($members, 'call_end', ['call_id' => (int) $c['id'], 'group' => true, 'reason' => 'ended']);
    gcall_broadcast($c);
    // Ist niemand dazugekommen, gilt der Anruf für die anderen als verpasst
    $alone = (int) $c['max_count'] <= 1;
    post_message($chatId, (int) $c['started_by'], 'call', '', null, null, [
        'group'    => true,
        'video'    => (bool) $c['video'],
        'status'   => $alone ? 'missed' : 'ended',
        'duration' => $alone ? 0 : max(0, $now - (int) $c['created_at']),
        'count'    => (int) $c['max_count'],
    ]);
}

/** Entfernt Teilnehmer, deren App sich nicht mehr meldet (abgestürzt, Netz weg). */
function gcall_cleanup(): void
{
    $stale = rows(
        "SELECT m.call_id, m.user_id FROM fk_group_call_members m JOIN fk_group_calls g ON g.id = m.call_id
          WHERE g.status = 'active' AND m.alive_at < ? LIMIT 50",
        [now_ms() - FK_GCALL_STALE_MS]
    );
    foreach ($stale as $s) {
        $c = row('SELECT * FROM fk_group_calls WHERE id = ?', [$s['call_id']]);
        if ($c) {
            gcall_remove($c, (int) $s['user_id']);
        }
    }
    // Anrufe ganz ohne Teilnehmer (sollte nicht vorkommen) schließen
    $empty = rows(
        "SELECT g.* FROM fk_group_calls g LEFT JOIN fk_group_call_members m ON m.call_id = g.id
          WHERE g.status = 'active' AND m.call_id IS NULL AND g.created_at < ? LIMIT 20",
        [now_ms() - 10000]
    );
    foreach ($empty as $c) {
        gcall_end($c);
    }
}

/** Ein Mitglied verlässt die Gruppe (oder wird entfernt): auch aus einem laufenden Anruf nehmen. */
function gcall_on_member_removed(int $chatId, int $userId): void
{
    $c = gcall_active($chatId);
    if ($c) {
        gcall_remove($c, $userId);
        emit([$userId], 'gcall_state', ['chat_id' => $chatId, 'call_id' => (int) $c['id'], 'ended' => true]);
        emit([$userId], 'call_end', ['call_id' => (int) $c['id'], 'group' => true, 'reason' => 'ended']);
    }
}
