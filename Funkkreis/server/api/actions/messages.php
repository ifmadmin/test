<?php
/**
 * Funkkreis – Nachrichten: laden, senden, bearbeiten, löschen, reagieren,
 * markieren, suchen, weiterleiten.
 */

/** Nachrichten eines Chats laden (seitenweise, neueste zuerst angefragt, aufsteigend geliefert). */
function api_messages_list(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    $m = require_member($chatId, $me['id']);
    $limit = max(1, min(100, int_in($in, 'limit', 40)));
    $cleared = (int) $m['cleared_before_id'];
    $hidden = ' AND NOT EXISTS (SELECT 1 FROM fk_hidden h WHERE h.message_id = m.id AND h.user_id = ?)';

    $around = int_in($in, 'around');
    if ($around > 0) {
        // Zu einer bestimmten Nachricht springen: etwas davor und danach laden
        $before = rows(
            "SELECT m.* FROM fk_messages m WHERE m.chat_id = ? AND m.id > ? AND m.id <= ? $hidden ORDER BY m.id DESC LIMIT 30",
            [$chatId, $cleared, $around, $me['id']]
        );
        $after = rows(
            "SELECT m.* FROM fk_messages m WHERE m.chat_id = ? AND m.id > ? AND m.id > ? $hidden ORDER BY m.id ASC LIMIT 30",
            [$chatId, $cleared, $around, $me['id']]
        );
        $list = array_merge(array_reverse($before), $after);
        return [
            'messages'    => messages_payload($list, $me['id']),
            'more_before' => count($before) === 30,
            'more_after'  => count($after) === 30,
        ];
    }

    $after = int_in($in, 'after');
    if ($after > 0) {
        $list = rows(
            "SELECT m.* FROM fk_messages m WHERE m.chat_id = ? AND m.id > ? AND m.id > ? $hidden ORDER BY m.id ASC LIMIT $limit",
            [$chatId, $cleared, $after, $me['id']]
        );
        return ['messages' => messages_payload($list, $me['id']), 'more_after' => count($list) === $limit];
    }

    $before = int_in($in, 'before');
    $sql = "SELECT m.* FROM fk_messages m WHERE m.chat_id = ? AND m.id > ?";
    $params = [$chatId, $cleared];
    if ($before > 0) {
        $sql .= ' AND m.id < ?';
        $params[] = $before;
    }
    $params[] = $me['id'];
    $list = rows($sql . $hidden . " ORDER BY m.id DESC LIMIT $limit", $params);
    return [
        'messages'    => messages_payload(array_reverse($list), $me['id']),
        'more_before' => count($list) === $limit,
    ];
}

/** Nachricht senden. */
function api_messages_send(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_member($chatId, $me['id']);

    $body = str_in($in, 'body', FK_MAX_BODY);
    $clientId = str_in($in, 'client_id', 40);
    if ($clientId !== '' && !preg_match('/^[A-Za-z0-9_-]{6,40}$/', $clientId)) {
        $clientId = '';
    }
    if ($clientId !== '') {
        // Doppelt gesendet (z. B. nach Verbindungsabbruch)? Dann die vorhandene zurückgeben.
        $dup = (int) val('SELECT id FROM fk_messages WHERE sender_id = ? AND client_id = ?', [$me['id'], $clientId]);
        if ($dup) {
            return ['message' => message_payload($dup, $me['id'])];
        }
    }

    $type = 'text';
    $meta = null;
    $fileId = int_in($in, 'file_id') ?: null;
    $inMeta = is_array($in['meta'] ?? null) ? $in['meta'] : [];

    if ($fileId) {
        $f = row("SELECT * FROM fk_files WHERE id = ? AND uploader_id = ? AND status = 'ready' AND purpose = 'message'", [$fileId, $me['id']]);
        if (!$f) {
            fail('file', 'Die Datei wurde nicht gefunden. Bitte erneut hochladen.');
        }
        $type = in_array($f['kind'], ['image', 'video', 'audio'], true) ? $f['kind'] : 'file';
        if ($type === 'audio') {
            $meta = ['voice' => !empty($inMeta['voice'])];
            if (isset($inMeta['waveform']) && is_array($inMeta['waveform'])) {
                $meta['waveform'] = array_map(function ($v) {
                    return max(0, min(100, (int) $v));
                }, array_slice(array_values($inMeta['waveform']), 0, 64));
            }
        }
    } elseif (($in['type'] ?? '') === 'location') {
        $lat = (float) ($inMeta['lat'] ?? 999);
        $lng = (float) ($inMeta['lng'] ?? 999);
        if (abs($lat) > 90 || abs($lng) > 180) {
            fail('location', 'Ungültiger Standort.');
        }
        $type = 'location';
        $meta = ['lat' => round($lat, 6), 'lng' => round($lng, 6), 'acc' => max(0, (int) ($inMeta['acc'] ?? 0))];
    } elseif ($body === '') {
        fail('empty', 'Die Nachricht ist leer.');
    }

    $replyTo = int_in($in, 'reply_to') ?: null;
    if ($replyTo && !val('SELECT 1 FROM fk_messages WHERE id = ? AND chat_id = ?', [$replyTo, $chatId])) {
        $replyTo = null;
    }

    try {
        $p = post_message($chatId, $me['id'], $type, $body, $fileId, $replyTo, $meta, $clientId !== '' ? $clientId : null);
    } catch (PDOException $e) {
        if ($clientId !== '') {
            $dup = (int) val('SELECT id FROM fk_messages WHERE sender_id = ? AND client_id = ?', [$me['id'], $clientId]);
            if ($dup) {
                return ['message' => message_payload($dup, $me['id'])];
            }
        }
        throw $e;
    }
    return ['message' => $p];
}

/** Eigene Nachricht laden und Rechte prüfen. */
function own_message(int $id, int $userId): array
{
    $m = row('SELECT * FROM fk_messages WHERE id = ?', [$id]);
    if (!$m || $m['deleted_at']) {
        fail('message', 'Nachricht nicht gefunden.', 404);
    }
    require_member((int) $m['chat_id'], $userId);
    return $m;
}

/** Eigene Textnachricht (oder Bildunterschrift) bearbeiten. */
function api_messages_edit(): array
{
    $me = require_user();
    $in = input();
    $m = own_message(int_in($in, 'id'), $me['id']);
    if ((int) $m['sender_id'] !== $me['id'] || !in_array($m['type'], ['text', 'image', 'video', 'file'], true)) {
        fail('forbidden', 'Diese Nachricht kann nicht bearbeitet werden.', 403);
    }
    $body = str_in($in, 'body', FK_MAX_BODY);
    if ($body === '' && $m['type'] === 'text') {
        fail('empty', 'Die Nachricht ist leer.');
    }
    if ($body !== $m['body']) {
        q('UPDATE fk_messages SET body = ?, edited_at = ? WHERE id = ?', [$body, now_ms(), $m['id']]);
        broadcast_message_update((int) $m['id']);
    }
    return ['message' => message_payload((int) $m['id'], $me['id'])];
}

/**
 * Nachricht löschen.
 *   all = true : für alle (nur eigene Nachrichten oder als Gruppen-Admin)
 *   all = false: nur für mich ausblenden
 */
function api_messages_delete(): array
{
    $me = require_user();
    $in = input();
    $m = row('SELECT * FROM fk_messages WHERE id = ?', [int_in($in, 'id')]);
    if (!$m) {
        fail('message', 'Nachricht nicht gefunden.', 404);
    }
    $member = require_member((int) $m['chat_id'], $me['id']);

    if (bool_in($in, 'all')) {
        if ($m['deleted_at']) {
            return ['ok' => true];
        }
        if ((int) $m['sender_id'] !== $me['id'] && $member['role'] !== 'admin') {
            fail('forbidden', 'Nur eigene Nachrichten können für alle gelöscht werden.', 403);
        }
        if ($m['type'] === 'system') {
            fail('forbidden', 'Diese Nachricht kann nicht gelöscht werden.', 403);
        }
        q("UPDATE fk_messages SET deleted_at = ?, body = '', meta = NULL WHERE id = ?", [now_ms(), $m['id']]);
        q('DELETE FROM fk_reactions WHERE message_id = ?', [$m['id']]);
        q('DELETE FROM fk_stars WHERE message_id = ?', [$m['id']]);
        if ($m['file_id']) {
            file_remove_if_unused((int) $m['file_id']);
        }
        broadcast_message_update((int) $m['id']);
    } else {
        q('INSERT IGNORE INTO fk_hidden (user_id, message_id) VALUES (?, ?)', [$me['id'], $m['id']]);
        q('DELETE FROM fk_stars WHERE user_id = ? AND message_id = ?', [$me['id'], $m['id']]);
        $chat = chats_payload($me['id'], (int) $m['chat_id'])[0];
        emit([$me['id']], 'message_hidden', ['chat_id' => (int) $m['chat_id'], 'id' => (int) $m['id'], 'chat' => $chat]);
    }
    return ['ok' => true];
}

/** Mit einem Emoji reagieren (leeres Emoji entfernt die Reaktion). */
function api_messages_react(): array
{
    $me = require_user();
    $in = input();
    $m = own_message(int_in($in, 'id'), $me['id']);
    if ($m['type'] === 'system') {
        fail('forbidden', 'Darauf kann nicht reagiert werden.', 403);
    }
    $emoji = str_in($in, 'emoji', 16);
    if ($emoji === '' || preg_match('/[\x00-\x7F]/', str_replace(['#', '*', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'], '', $emoji))) {
        // leer oder kein Emoji -> Reaktion entfernen
        q('DELETE FROM fk_reactions WHERE message_id = ? AND user_id = ?', [$m['id'], $me['id']]);
    } else {
        q(
            'INSERT INTO fk_reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?)
             ON DUPLICATE KEY UPDATE emoji = VALUES(emoji), created_at = VALUES(created_at)',
            [$m['id'], $me['id'], $emoji, now_ms()]
        );
    }
    broadcast_message_update((int) $m['id']);
    return ['message' => message_payload((int) $m['id'], $me['id'])];
}

/** Nachricht mit Stern markieren. */
function api_messages_star(): array
{
    $me = require_user();
    $in = input();
    $m = own_message(int_in($in, 'id'), $me['id']);
    if (bool_in($in, 'on')) {
        q('INSERT IGNORE INTO fk_stars (user_id, message_id, created_at) VALUES (?,?,?)', [$me['id'], $m['id'], now_ms()]);
    } else {
        q('DELETE FROM fk_stars WHERE user_id = ? AND message_id = ?', [$me['id'], $m['id']]);
    }
    return ['message' => message_payload((int) $m['id'], $me['id'])];
}

/** Alle mit Stern markierten Nachrichten. */
function api_messages_starred(): array
{
    $me = require_user();
    $msgRows = rows(
        'SELECT m.* FROM fk_stars s
           JOIN fk_messages m ON m.id = s.message_id
           JOIN fk_chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = s.user_id
          WHERE s.user_id = ? AND m.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 200',
        [$me['id']]
    );
    return ['messages' => messages_payload($msgRows, $me['id'])];
}

/** Volltextsuche in den eigenen Chats (oder in einem bestimmten). */
function api_messages_search(): array
{
    $me = require_user();
    $in = input();
    $term = str_in($in, 'q', 80);
    if (mb_strlen($term) < 2) {
        return ['messages' => []];
    }
    $like = '%' . addcslashes($term, '%_\\') . '%';
    $sql = "SELECT m.* FROM fk_messages m
              JOIN fk_chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
             WHERE m.deleted_at IS NULL AND m.type IN ('text','image','video','file')
               AND m.id > cm.cleared_before_id AND m.body LIKE ?
               AND NOT EXISTS (SELECT 1 FROM fk_hidden h WHERE h.message_id = m.id AND h.user_id = cm.user_id)";
    $params = [$me['id'], $like];
    $chatId = int_in($in, 'chat_id');
    if ($chatId > 0) {
        $sql .= ' AND m.chat_id = ?';
        $params[] = $chatId;
    }
    $msgRows = rows($sql . ' ORDER BY m.id DESC LIMIT 60', $params);
    return ['messages' => messages_payload($msgRows, $me['id'])];
}

/** Nachrichten in andere Chats weiterleiten. */
function api_messages_forward(): array
{
    $me = require_user();
    $in = input();
    $ids = array_slice(int_list($in['ids'] ?? []), 0, 20);
    $chatIds = array_slice(int_list($in['chat_ids'] ?? []), 0, 10);
    if (!$ids || !$chatIds) {
        fail('empty', 'Nichts zum Weiterleiten ausgewählt.');
    }
    sort($ids);
    $sent = 0;
    foreach ($chatIds as $chatId) {
        if (!member_of($chatId, $me['id'])) {
            continue;
        }
        foreach ($ids as $id) {
            $m = row('SELECT * FROM fk_messages WHERE id = ? AND deleted_at IS NULL', [$id]);
            if (!$m || !member_of((int) $m['chat_id'], $me['id'])) {
                continue;
            }
            if (!in_array($m['type'], ['text', 'image', 'video', 'audio', 'ptt', 'file', 'location'], true)) {
                continue;
            }
            $meta = $m['meta'] ? json_decode($m['meta'], true) : null;
            $type = $m['type'] === 'ptt' ? 'audio' : $m['type'];
            if ($m['type'] === 'ptt' && is_array($meta)) {
                unset($meta['live']);
                $meta['voice'] = true;
            }
            post_message($chatId, $me['id'], $type, $m['body'], $m['file_id'] ? (int) $m['file_id'] : null, null, is_array($meta) ? $meta : null, null, true);
            $sent++;
        }
    }
    return ['ok' => true, 'sent' => $sent];
}
