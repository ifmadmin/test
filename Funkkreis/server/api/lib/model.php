<?php
/**
 * Funkkreis – Datenmodell: Benutzer, Chats, Nachrichten, Dateien.
 * Hier wird festgelegt, wie Datensätze als JSON an die App gehen.
 */

const FK_ONLINE_MS = 40000;   // so lange nach dem letzten Lebenszeichen gilt man als "online"
const FK_MAX_BODY  = 8000;    // maximale Länge einer Textnachricht

// ---------------------------------------------------------------------------
// Benutzer
// ---------------------------------------------------------------------------

function user_payload(array $u): array
{
    return [
        'id'        => (int) $u['id'],
        'username'  => $u['username'],
        'name'      => $u['display_name'],
        'about'     => $u['about'],
        'avatar'    => $u['avatar_file_id'] ? (int) $u['avatar_file_id'] : null,
        'last_seen' => (int) $u['last_seen'],
        'admin'     => (bool) $u['is_admin'],
        'active'    => (bool) $u['is_active'],
    ];
}

function users_payload(): array
{
    return array_map('user_payload', rows('SELECT * FROM fk_users ORDER BY display_name'));
}

function user_by_id(int $id): ?array
{
    return row('SELECT * FROM fk_users WHERE id = ?', [$id]);
}

function online_user_ids(): array
{
    return array_map('intval', array_column(
        rows('SELECT id FROM fk_users WHERE last_seen > ? AND is_active = 1', [now_ms() - FK_ONLINE_MS]),
        'id'
    ));
}

// ---------------------------------------------------------------------------
// Mitgliedschaft
// ---------------------------------------------------------------------------

function member_of(int $chatId, int $userId): ?array
{
    return row('SELECT * FROM fk_chat_members WHERE chat_id = ? AND user_id = ?', [$chatId, $userId]);
}

/** Bricht ab, wenn der Benutzer nicht Mitglied des Chats ist. */
function require_member(int $chatId, int $userId): array
{
    $m = member_of($chatId, $userId);
    if (!$m) {
        fail('not_member', 'Du bist kein Mitglied dieses Chats.', 403);
    }
    return $m;
}

function chat_member_ids(int $chatId): array
{
    return array_map('intval', array_column(
        rows('SELECT user_id FROM fk_chat_members WHERE chat_id = ?', [$chatId]),
        'user_id'
    ));
}

// ---------------------------------------------------------------------------
// Dateien
// ---------------------------------------------------------------------------

function storage_path(string $name, bool $thumb = false): string
{
    $dir = rtrim((string) cfg('storage_dir'), '/\\') . '/files/' . substr($name, 0, 2);
    if (!is_dir($dir)) {
        @mkdir($dir, 0770, true);
    }
    return $dir . '/' . $name . ($thumb ? '.t' : '');
}

function file_payload(array $f): array
{
    return [
        'id'       => (int) $f['id'],
        'kind'     => $f['kind'],
        'mime'     => $f['mime'],
        'size'     => (int) $f['size'],
        'name'     => $f['original_name'],
        'w'        => (int) $f['width'],
        'h'        => (int) $f['height'],
        'duration' => (int) $f['duration'],
        'thumb'    => (bool) $f['has_thumb'],
    ];
}

/** Löscht eine Datei von der Platte und aus der Datenbank. */
function file_remove(array $f): void
{
    @unlink(storage_path($f['storage_name']));
    @unlink(storage_path($f['storage_name'], true));
    q('DELETE FROM fk_files WHERE id = ?', [$f['id']]);
}

/** Löscht die Datei, sofern keine (nicht gelöschte) Nachricht und kein Profilbild sie mehr nutzt. */
function file_remove_if_unused(int $fileId): void
{
    $used = val('SELECT COUNT(*) FROM fk_messages WHERE file_id = ? AND deleted_at IS NULL', [$fileId]);
    if ((int) $used > 0) {
        return;
    }
    if (val('SELECT COUNT(*) FROM fk_users WHERE avatar_file_id = ?', [$fileId])
        || val('SELECT COUNT(*) FROM fk_chats WHERE avatar_file_id = ?', [$fileId])) {
        return;
    }
    $f = row('SELECT * FROM fk_files WHERE id = ?', [$fileId]);
    if ($f) {
        file_remove($f);
    }
}

/** Darf der Benutzer diese Datei sehen? */
function can_access_file(array $f, int $userId): bool
{
    if ($f['purpose'] === 'avatar' || (int) $f['uploader_id'] === $userId) {
        return true;
    }
    return (bool) val(
        'SELECT 1 FROM fk_messages m
           JOIN fk_chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
          WHERE m.file_id = ? AND m.deleted_at IS NULL LIMIT 1',
        [$userId, $f['id']]
    );
}

// ---------------------------------------------------------------------------
// Nachrichten
// ---------------------------------------------------------------------------

/**
 * Wandelt Nachrichten-Zeilen in das JSON-Format der App um.
 * $forUser > 0 ergänzt persönliche Angaben (Stern-Markierung).
 */
function messages_payload(array $msgRows, int $forUser = 0): array
{
    if (!$msgRows) {
        return [];
    }
    $ids = [];
    $fileIds = [];
    $replyIds = [];
    foreach ($msgRows as $m) {
        $ids[] = (int) $m['id'];
        if ($m['file_id'] && !$m['deleted_at']) {
            $fileIds[(int) $m['file_id']] = true;
        }
        if ($m['reply_to_id'] && !$m['deleted_at']) {
            $replyIds[(int) $m['reply_to_id']] = true;
        }
    }

    // Zitierte Nachrichten
    $replies = [];
    if ($replyIds) {
        $list = array_keys($replyIds);
        foreach (rows('SELECT id, chat_id, sender_id, type, body, file_id, deleted_at FROM fk_messages WHERE id IN (' . marks($list) . ')', $list) as $r) {
            $replies[(int) $r['id']] = $r;
            if ($r['file_id'] && !$r['deleted_at']) {
                $fileIds[(int) $r['file_id']] = true;
            }
        }
    }

    $files = [];
    if ($fileIds) {
        $list = array_keys($fileIds);
        foreach (rows('SELECT * FROM fk_files WHERE id IN (' . marks($list) . ')', $list) as $f) {
            $files[(int) $f['id']] = $f;
        }
    }

    $reactions = [];
    foreach (rows('SELECT message_id, user_id, emoji FROM fk_reactions WHERE message_id IN (' . marks($ids) . ') ORDER BY created_at', $ids) as $r) {
        $reactions[(int) $r['message_id']][$r['emoji']][] = (int) $r['user_id'];
    }

    $stars = [];
    if ($forUser > 0) {
        $params = array_merge([$forUser], $ids);
        foreach (rows('SELECT message_id FROM fk_stars WHERE user_id = ? AND message_id IN (' . marks($ids) . ')', $params) as $r) {
            $stars[(int) $r['message_id']] = true;
        }
    }

    $out = [];
    foreach ($msgRows as $m) {
        $id = (int) $m['id'];
        $deleted = !empty($m['deleted_at']);
        $p = [
            'id'        => $id,
            'chat_id'   => (int) $m['chat_id'],
            'sender_id' => (int) $m['sender_id'],
            'type'      => $deleted ? 'deleted' : $m['type'],
            'body'      => $deleted ? '' : $m['body'],
            'file'      => null,
            'reply'     => null,
            'forwarded' => !$deleted && !empty($m['forwarded']),
            'meta'      => null,
            'client_id' => $m['client_id'],
            'at'        => (int) $m['created_at'],
            'edited'    => !$deleted && !empty($m['edited_at']),
            'reactions' => $deleted ? new stdClass() : (object) ($reactions[$id] ?? []),
        ];
        if (!$deleted) {
            if ($m['meta']) {
                $meta = json_decode($m['meta'], true);
                $p['meta'] = is_array($meta) ? $meta : null;
            }
            if ($m['file_id'] && isset($files[(int) $m['file_id']])) {
                $p['file'] = file_payload($files[(int) $m['file_id']]);
            }
            if ($m['reply_to_id'] && isset($replies[(int) $m['reply_to_id']])) {
                $r = $replies[(int) $m['reply_to_id']];
                // Zitat nur aus demselben Chat anzeigen
                if ((int) $r['chat_id'] === (int) $m['chat_id']) {
                    $rDeleted = !empty($r['deleted_at']);
                    $rf = (!$rDeleted && $r['file_id'] && isset($files[(int) $r['file_id']])) ? $files[(int) $r['file_id']] : null;
                    $p['reply'] = [
                        'id'        => (int) $r['id'],
                        'sender_id' => (int) $r['sender_id'],
                        'type'      => $rDeleted ? 'deleted' : $r['type'],
                        'body'      => $rDeleted ? '' : mb_substr($r['body'], 0, 160),
                        'thumb'     => ($rf && $rf['has_thumb']) ? (int) $rf['id'] : null,
                    ];
                }
            }
        }
        if ($forUser > 0) {
            $p['starred'] = isset($stars[$id]);
        }
        $out[] = $p;
    }
    return $out;
}

function message_payload(int $id, int $forUser = 0): ?array
{
    $r = row('SELECT * FROM fk_messages WHERE id = ?', [$id]);
    if (!$r) {
        return null;
    }
    return messages_payload([$r], $forUser)[0];
}

/** Kurztext einer Nachricht für Benachrichtigungen. */
function message_preview(array $p): string
{
    switch ($p['type']) {
        case 'text':     return mb_substr($p['body'], 0, 140);
        case 'image':    return '📷 Foto' . ($p['body'] !== '' ? ': ' . mb_substr($p['body'], 0, 100) : '');
        case 'video':    return '🎬 Video' . ($p['body'] !== '' ? ': ' . mb_substr($p['body'], 0, 100) : '');
        case 'audio':    return '🎤 Sprachnachricht';
        case 'ptt':      return '📻 Funkspruch';
        case 'file':     return '📎 ' . ($p['file']['name'] ?? 'Datei');
        case 'location': return '📍 Standort';
        case 'call':     return '📞 Anruf';
        case 'deleted':  return 'Nachricht gelöscht';
        default:         return 'Neue Nachricht';
    }
}

/**
 * Speichert eine Nachricht und verteilt sie an alle Mitglieder.
 * Gibt die fertige Nachricht (für den Absender) zurück.
 */
function post_message(int $chatId, int $senderId, string $type, string $body = '', ?int $fileId = null, ?int $replyTo = null, ?array $meta = null, ?string $clientId = null, bool $forwarded = false): array
{
    $now = now_ms();
    $id = insert(
        'INSERT INTO fk_messages (chat_id, sender_id, type, body, file_id, reply_to_id, forwarded, meta, client_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)',
        [$chatId, $senderId, $type, $body, $fileId, $replyTo, $forwarded ? 1 : 0, $meta ? json_encode($meta, JSON_UNESCAPED_UNICODE) : null, $clientId, $now]
    );
    q('UPDATE fk_chats SET last_activity = ? WHERE id = ?', [$now, $chatId]);
    // Der Absender hat seine eigene Nachricht natürlich gelesen
    q(
        'UPDATE fk_chat_members SET last_read_id = GREATEST(last_read_id, ?), last_delivered_id = GREATEST(last_delivered_id, ?), archived = 0
          WHERE chat_id = ? AND user_id = ?',
        [$id, $id, $chatId, $senderId]
    );
    // Archivierte Chats tauchen bei neuen Nachrichten wieder auf
    if ($type !== 'system') {
        q('UPDATE fk_chat_members SET archived = 0 WHERE chat_id = ? AND archived = 1 AND muted = 0', [$chatId]);
    }
    return broadcast_message($id);
}

/** Schickt eine (neue) Nachricht als Ereignis an alle Mitglieder des Chats. */
function broadcast_message(int $id): array
{
    $p = message_payload($id);
    emit(chat_member_ids($p['chat_id']), 'message', ['message' => $p]);
    $p['starred'] = false;
    return $p;
}

/** Meldet eine geänderte Nachricht (bearbeitet, gelöscht, Reaktion) an alle Mitglieder. */
function broadcast_message_update(int $id): ?array
{
    $p = message_payload($id);
    if ($p) {
        emit(chat_member_ids($p['chat_id']), 'message_update', ['message' => $p]);
    }
    return $p;
}

/** Hinweiszeile im Chat ("Anna hat Ben hinzugefügt"). */
function system_message(int $chatId, int $actorId, array $meta): void
{
    post_message($chatId, $actorId, 'system', '', null, null, $meta);
}

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------

/**
 * Liefert die Chats eines Benutzers (oder nur einen bestimmten) inklusive
 * Mitgliedern, letzter Nachricht und Zahl der ungelesenen Nachrichten.
 */
function chats_payload(int $userId, int $onlyChatId = 0): array
{
    $sql = "SELECT c.*, cm.role, cm.last_read_id, cm.cleared_before_id, cm.muted, cm.pinned, cm.archived, cm.ptt_listen,
                   (SELECT MAX(m.id) FROM fk_messages m
                     WHERE m.chat_id = c.id AND m.id > cm.cleared_before_id
                       AND NOT EXISTS (SELECT 1 FROM fk_hidden h WHERE h.message_id = m.id AND h.user_id = cm.user_id)) AS last_id,
                   (SELECT COUNT(*) FROM fk_messages m
                     WHERE m.chat_id = c.id AND m.id > cm.last_read_id AND m.id > cm.cleared_before_id
                       AND m.sender_id <> cm.user_id AND m.deleted_at IS NULL AND m.type <> 'system') AS unread
              FROM fk_chat_members cm JOIN fk_chats c ON c.id = cm.chat_id
             WHERE cm.user_id = ?";
    $params = [$userId];
    if ($onlyChatId > 0) {
        $sql .= ' AND c.id = ?';
        $params[] = $onlyChatId;
    }
    $chatRows = rows($sql, $params);
    if (!$chatRows) {
        return [];
    }
    $chatIds = array_map('intval', array_column($chatRows, 'id'));

    $members = [];
    foreach (rows('SELECT chat_id, user_id, role, last_read_id, last_delivered_id FROM fk_chat_members WHERE chat_id IN (' . marks($chatIds) . ')', $chatIds) as $m) {
        $members[(int) $m['chat_id']][] = [
            'id'        => (int) $m['user_id'],
            'role'      => $m['role'],
            'read'      => (int) $m['last_read_id'],
            'delivered' => (int) $m['last_delivered_id'],
        ];
    }

    $lastIds = array_values(array_filter(array_map('intval', array_column($chatRows, 'last_id'))));
    $last = [];
    if ($lastIds) {
        $msgRows = rows('SELECT * FROM fk_messages WHERE id IN (' . marks($lastIds) . ')', $lastIds);
        foreach (messages_payload($msgRows, $userId) as $p) {
            $last[$p['chat_id']] = $p;
        }
    }

    $out = [];
    foreach ($chatRows as $c) {
        $cid = (int) $c['id'];
        $out[] = [
            'id'         => $cid,
            'type'       => $c['type'],
            'title'      => $c['title'],
            'about'      => $c['about'],
            'avatar'     => $c['avatar_file_id'] ? (int) $c['avatar_file_id'] : null,
            'created_by' => (int) $c['created_by'],
            'created_at' => (int) $c['created_at'],
            'activity'   => (int) $c['last_activity'],
            'members'    => $members[$cid] ?? [],
            'role'       => $c['role'],
            'muted'      => (bool) $c['muted'],
            'pinned'     => (bool) $c['pinned'],
            'archived'   => (bool) $c['archived'],
            'ptt'        => (bool) $c['ptt_listen'],
            'unread'     => (int) $c['unread'],
            'last'       => $last[$cid] ?? null,
        ];
    }
    return $out;
}

/** Schickt den aktuellen Stand eines Chats an alle Mitglieder (je Mitglied passend). */
function broadcast_chat(int $chatId): void
{
    foreach (chat_member_ids($chatId) as $uid) {
        $list = chats_payload($uid, $chatId);
        if ($list) {
            emit([$uid], 'chat', ['chat' => $list[0]]);
        }
    }
}

/**
 * Vermerkt, dass Nachrichten das Gerät eines Benutzers erreicht haben
 * (zweiter Haken) und informiert die anderen Mitglieder.
 * $chatMax: [chat_id => höchste zugestellte Nachrichten-ID]
 */
function mark_delivered(int $userId, array $chatMax): void
{
    foreach ($chatMax as $chatId => $maxId) {
        $st = q(
            'UPDATE fk_chat_members SET last_delivered_id = ? WHERE chat_id = ? AND user_id = ? AND last_delivered_id < ?',
            [$maxId, $chatId, $userId, $maxId]
        );
        if ($st->rowCount() > 0) {
            $m = member_of((int) $chatId, $userId);
            emit(chat_member_ids((int) $chatId), 'receipt', [
                'chat_id'   => (int) $chatId,
                'user_id'   => $userId,
                'read'      => (int) $m['last_read_id'],
                'delivered' => (int) $m['last_delivered_id'],
            ]);
        }
    }
}

/** Beim Start der App: alles bisher Empfangene gilt als zugestellt. */
function mark_all_delivered(int $userId): void
{
    $pending = rows(
        'SELECT cm.chat_id, (SELECT MAX(m.id) FROM fk_messages m WHERE m.chat_id = cm.chat_id) AS max_id, cm.last_delivered_id
           FROM fk_chat_members cm WHERE cm.user_id = ?',
        [$userId]
    );
    $todo = [];
    foreach ($pending as $p) {
        if ((int) $p['max_id'] > (int) $p['last_delivered_id']) {
            $todo[(int) $p['chat_id']] = (int) $p['max_id'];
        }
    }
    mark_delivered($userId, $todo);
}

// ---------------------------------------------------------------------------
// Anrufe
// ---------------------------------------------------------------------------

function call_payload(array $c): array
{
    return [
        'id'        => (int) $c['id'],
        'chat_id'   => (int) $c['chat_id'],
        'caller_id' => (int) $c['caller_id'],
        'callee_id' => (int) $c['callee_id'],
        'video'     => (bool) $c['video'],
        'status'    => $c['status'],
        'at'        => (int) $c['created_at'],
    ];
}

/** Anrufe, die ewig "klingeln" (z. B. App des Anrufers abgestürzt), als verpasst beenden. */
function close_stale_calls(): void
{
    $stale = rows("SELECT * FROM fk_calls WHERE status = 'ringing' AND created_at < ? LIMIT 20", [now_ms() - 70000]);
    foreach ($stale as $c) {
        $st = q("UPDATE fk_calls SET status = 'missed', ended_at = ? WHERE id = ? AND status = 'ringing'", [now_ms(), $c['id']]);
        if ($st->rowCount() > 0) {
            post_message((int) $c['chat_id'], (int) $c['caller_id'], 'call', '', null, null, ['video' => (bool) $c['video'], 'status' => 'missed', 'duration' => 0]);
            emit([(int) $c['caller_id'], (int) $c['callee_id']], 'call_end', ['call_id' => (int) $c['id'], 'reason' => 'missed']);
        }
    }
    // Gespräche ohne Lebenszeichen (App abgestürzt, Netz weg) schließen
    $dead = rows("SELECT * FROM fk_calls WHERE status = 'active' AND alive_at < ? LIMIT 20", [now_ms() - 60000]);
    foreach ($dead as $c) {
        $st = q("UPDATE fk_calls SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'active'", [now_ms(), $c['id']]);
        if ($st->rowCount() > 0) {
            $duration = max(0, (int) $c['alive_at'] - (int) $c['answered_at']);
            post_message((int) $c['chat_id'], (int) $c['caller_id'], 'call', '', null, null, ['video' => (bool) $c['video'], 'status' => 'ended', 'duration' => $duration]);
            emit([(int) $c['caller_id'], (int) $c['callee_id']], 'call_end', ['call_id' => (int) $c['id'], 'reason' => 'ended']);
        }
    }
}
