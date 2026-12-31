<?php
/**
 * Funkkreis – Chats: Einzelchats, Gruppen, Mitglieder, Lesebestätigungen.
 */

function api_chats_list(): array
{
    $me = require_user();
    return ['chats' => chats_payload($me['id'])];
}

function api_chats_get(): array
{
    $me = require_user();
    $chatId = int_in(input(), 'chat_id');
    $list = chats_payload($me['id'], $chatId);
    if (!$list) {
        fail('not_member', 'Chat nicht gefunden.', 404);
    }
    return ['chat' => $list[0]];
}

/** Einzelchat mit einem Benutzer öffnen (wird bei Bedarf angelegt). */
function api_chats_direct(): array
{
    $me = require_user();
    $other = int_in(input(), 'user_id');
    $u = user_by_id($other);
    if (!$u) {
        fail('user', 'Benutzer nicht gefunden.', 404);
    }
    $key = min($me['id'], $other) . ':' . max($me['id'], $other);
    $chatId = (int) val('SELECT id FROM fk_chats WHERE direct_key = ?', [$key]);
    if (!$chatId) {
        $now = now_ms();
        try {
            $chatId = insert(
                "INSERT INTO fk_chats (type, direct_key, created_by, created_at, last_activity) VALUES ('direct', ?, ?, ?, ?)",
                [$key, $me['id'], $now, $now]
            );
            q('INSERT IGNORE INTO fk_chat_members (chat_id, user_id, joined_at) VALUES (?,?,?)', [$chatId, $me['id'], $now]);
            if ($other !== $me['id']) {
                q('INSERT IGNORE INTO fk_chat_members (chat_id, user_id, joined_at) VALUES (?,?,?)', [$chatId, $other, $now]);
            }
        } catch (PDOException $e) {
            // Beide haben gleichzeitig angelegt -> den vorhandenen nehmen
            $chatId = (int) val('SELECT id FROM fk_chats WHERE direct_key = ?', [$key]);
        }
    }
    return ['chat' => chats_payload($me['id'], $chatId)[0]];
}

/** Prüft, ob eine Datei als Profil-/Gruppenbild taugt. */
function check_avatar_file(int $fileId, int $userId): void
{
    $f = row("SELECT * FROM fk_files WHERE id = ? AND uploader_id = ? AND status = 'ready'", [$fileId, $userId]);
    if (!$f || $f['kind'] !== 'image' || $f['purpose'] !== 'avatar') {
        fail('avatar', 'Das Bild konnte nicht verwendet werden.');
    }
}

/** Neue Gruppe anlegen. */
function api_chats_group(): array
{
    $me = require_user();
    $in = input();
    $title = str_in($in, 'title', 80);
    if ($title === '') {
        fail('title', 'Bitte einen Gruppennamen eingeben.');
    }
    $ids = int_list($in['members'] ?? []);
    $ids = array_values(array_diff($ids, [$me['id']]));
    if (count($ids) > 255) {
        fail('members', 'Zu viele Mitglieder.');
    }
    $valid = [];
    if ($ids) {
        $valid = array_map('intval', array_column(
            rows('SELECT id FROM fk_users WHERE is_active = 1 AND id IN (' . marks($ids) . ')', $ids),
            'id'
        ));
    }
    $avatar = int_in($in, 'avatar');
    if ($avatar) {
        check_avatar_file($avatar, $me['id']);
    }
    $now = now_ms();
    $chatId = insert(
        "INSERT INTO fk_chats (type, title, about, avatar_file_id, created_by, created_at, last_activity) VALUES ('group', ?, ?, ?, ?, ?, ?)",
        [$title, str_in($in, 'about', 190), $avatar ?: null, $me['id'], $now, $now]
    );
    q("INSERT INTO fk_chat_members (chat_id, user_id, role, joined_at) VALUES (?,?,'admin',?)", [$chatId, $me['id'], $now]);
    foreach ($valid as $uid) {
        q("INSERT INTO fk_chat_members (chat_id, user_id, role, joined_at) VALUES (?,?,'member',?)", [$chatId, $uid, $now]);
    }
    broadcast_chat($chatId);
    system_message($chatId, $me['id'], ['event' => 'created', 'title' => $title]);
    return ['chat' => chats_payload($me['id'], $chatId)[0]];
}

/** Gruppe laden und sicherstellen, dass der Benutzer dort Admin ist. */
function require_group_admin(int $chatId, int $userId): array
{
    $c = row('SELECT * FROM fk_chats WHERE id = ?', [$chatId]);
    if (!$c || $c['type'] !== 'group') {
        fail('chat', 'Gruppe nicht gefunden.', 404);
    }
    $m = require_member($chatId, $userId);
    if ($m['role'] !== 'admin') {
        fail('forbidden', 'Das dürfen nur Gruppen-Admins.', 403);
    }
    return $c;
}

/** Gruppenname, Beschreibung oder Bild ändern. */
function api_chats_update(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    $c = require_group_admin($chatId, $me['id']);

    if (array_key_exists('title', $in)) {
        $title = str_in($in, 'title', 80);
        if ($title === '') {
            fail('title', 'Bitte einen Gruppennamen eingeben.');
        }
        if ($title !== $c['title']) {
            q('UPDATE fk_chats SET title = ? WHERE id = ?', [$title, $chatId]);
            system_message($chatId, $me['id'], ['event' => 'renamed', 'title' => $title]);
        }
    }
    if (array_key_exists('about', $in)) {
        q('UPDATE fk_chats SET about = ? WHERE id = ?', [str_in($in, 'about', 190), $chatId]);
    }
    if (array_key_exists('avatar', $in)) {
        $avatar = int_in($in, 'avatar');
        if ($avatar) {
            check_avatar_file($avatar, $me['id']);
        }
        $old = (int) $c['avatar_file_id'];
        q('UPDATE fk_chats SET avatar_file_id = ? WHERE id = ?', [$avatar ?: null, $chatId]);
        if ($old && $old !== $avatar) {
            file_remove_if_unused($old);
        }
        system_message($chatId, $me['id'], ['event' => 'avatar']);
    }
    broadcast_chat($chatId);
    return ['chat' => chats_payload($me['id'], $chatId)[0]];
}

/** Mitglieder zur Gruppe hinzufügen. */
function api_chats_add(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_group_admin($chatId, $me['id']);
    $ids = int_list($in['user_ids'] ?? []);
    $existing = chat_member_ids($chatId);
    $ids = array_values(array_diff($ids, $existing));
    $added = [];
    if ($ids) {
        $now = now_ms();
        $lastId = (int) val('SELECT COALESCE(MAX(id), 0) FROM fk_messages WHERE chat_id = ?', [$chatId]);
        foreach (rows('SELECT id FROM fk_users WHERE is_active = 1 AND id IN (' . marks($ids) . ')', $ids) as $u) {
            // Neue Mitglieder sehen nur Nachrichten ab ihrem Beitritt
            q(
                "INSERT IGNORE INTO fk_chat_members (chat_id, user_id, role, joined_at, last_read_id, last_delivered_id, cleared_before_id)
                 VALUES (?,?,'member',?,?,?,?)",
                [$chatId, $u['id'], $now, $lastId, $lastId, $lastId]
            );
            $added[] = (int) $u['id'];
        }
    }
    if ($added) {
        broadcast_chat($chatId);
        system_message($chatId, $me['id'], ['event' => 'added', 'users' => $added]);
    }
    return ['chat' => chats_payload($me['id'], $chatId)[0]];
}

/** Löscht einen Chat samt Nachrichten und Dateien. */
function delete_chat(int $chatId): void
{
    foreach (rows('SELECT DISTINCT f.* FROM fk_files f JOIN fk_messages m ON m.file_id = f.id WHERE m.chat_id = ?', [$chatId]) as $f) {
        $elsewhere = val('SELECT COUNT(*) FROM fk_messages WHERE file_id = ? AND chat_id <> ? AND deleted_at IS NULL', [$f['id'], $chatId]);
        if (!(int) $elsewhere) {
            file_remove($f);
        }
    }
    q('DELETE r FROM fk_reactions r JOIN fk_messages m ON m.id = r.message_id WHERE m.chat_id = ?', [$chatId]);
    q('DELETE s FROM fk_stars s JOIN fk_messages m ON m.id = s.message_id WHERE m.chat_id = ?', [$chatId]);
    q('DELETE h FROM fk_hidden h JOIN fk_messages m ON m.id = h.message_id WHERE m.chat_id = ?', [$chatId]);
    q('DELETE FROM fk_messages WHERE chat_id = ?', [$chatId]);
    q('DELETE m FROM fk_group_call_members m JOIN fk_group_calls g ON g.id = m.call_id WHERE g.chat_id = ?', [$chatId]);
    q('DELETE FROM fk_group_calls WHERE chat_id = ?', [$chatId]);
    q('DELETE FROM fk_chat_members WHERE chat_id = ?', [$chatId]);
    $c = row('SELECT avatar_file_id FROM fk_chats WHERE id = ?', [$chatId]);
    q('DELETE FROM fk_chats WHERE id = ?', [$chatId]);
    if ($c && $c['avatar_file_id']) {
        file_remove_if_unused((int) $c['avatar_file_id']);
    }
}

/** Entfernt ein Mitglied aus der Gruppe und regelt die Nachfolge, falls kein Admin bleibt. */
function remove_member(int $chatId, int $userId): void
{
    gcall_on_member_removed($chatId, $userId);       // ggf. auch aus dem laufenden Gruppenanruf nehmen
    q('DELETE FROM fk_chat_members WHERE chat_id = ? AND user_id = ?', [$chatId, $userId]);
    emit([$userId], 'chat_removed', ['chat_id' => $chatId]);
    $left = (int) val('SELECT COUNT(*) FROM fk_chat_members WHERE chat_id = ?', [$chatId]);
    if ($left === 0) {
        delete_chat($chatId);
        return;
    }
    $admins = (int) val("SELECT COUNT(*) FROM fk_chat_members WHERE chat_id = ? AND role = 'admin'", [$chatId]);
    if ($admins === 0) {
        $next = (int) val('SELECT user_id FROM fk_chat_members WHERE chat_id = ? ORDER BY joined_at, user_id LIMIT 1', [$chatId]);
        q("UPDATE fk_chat_members SET role = 'admin' WHERE chat_id = ? AND user_id = ?", [$chatId, $next]);
    }
}

/** Jemanden aus der Gruppe entfernen (nur Admins). */
function api_chats_remove(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    $userId = int_in($in, 'user_id');
    require_group_admin($chatId, $me['id']);
    if ($userId === $me['id'] || !member_of($chatId, $userId)) {
        fail('member', 'Mitglied nicht gefunden.');
    }
    system_message($chatId, $me['id'], ['event' => 'removed', 'users' => [$userId]]);
    remove_member($chatId, $userId);
    broadcast_chat($chatId);
    return ['chat' => chats_payload($me['id'], $chatId)[0]];
}

/** Admin-Rechte in der Gruppe vergeben oder entziehen. */
function api_chats_role(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    $userId = int_in($in, 'user_id');
    $role = str_in($in, 'role', 8) === 'admin' ? 'admin' : 'member';
    require_group_admin($chatId, $me['id']);
    if (!member_of($chatId, $userId)) {
        fail('member', 'Mitglied nicht gefunden.');
    }
    if ($role === 'member') {
        $admins = (int) val("SELECT COUNT(*) FROM fk_chat_members WHERE chat_id = ? AND role = 'admin' AND user_id <> ?", [$chatId, $userId]);
        if ($admins === 0) {
            fail('last_admin', 'Die Gruppe braucht mindestens einen Admin.');
        }
    }
    q('UPDATE fk_chat_members SET role = ? WHERE chat_id = ? AND user_id = ?', [$role, $chatId, $userId]);
    broadcast_chat($chatId);
    return ['chat' => chats_payload($me['id'], $chatId)[0]];
}

/** Gruppe verlassen. */
function api_chats_leave(): array
{
    $me = require_user();
    $chatId = int_in(input(), 'chat_id');
    $c = row('SELECT * FROM fk_chats WHERE id = ?', [$chatId]);
    if (!$c || $c['type'] !== 'group') {
        fail('chat', 'Gruppe nicht gefunden.', 404);
    }
    require_member($chatId, $me['id']);
    system_message($chatId, $me['id'], ['event' => 'left']);
    remove_member($chatId, $me['id']);
    if (val('SELECT 1 FROM fk_chats WHERE id = ?', [$chatId])) {
        broadcast_chat($chatId);
    }
    return ['ok' => true];
}

/** Persönliche Einstellungen eines Chats: stumm, angeheftet, archiviert, Funk mithören. */
function api_chats_flags(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_member($chatId, $me['id']);
    $map = ['muted' => 'muted', 'pinned' => 'pinned', 'archived' => 'archived', 'ptt' => 'ptt_listen'];
    foreach ($map as $key => $col) {
        if (array_key_exists($key, $in)) {
            q("UPDATE fk_chat_members SET $col = ? WHERE chat_id = ? AND user_id = ?", [bool_in($in, $key) ? 1 : 0, $chatId, $me['id']]);
        }
    }
    $chat = chats_payload($me['id'], $chatId)[0];
    emit([$me['id']], 'chat', ['chat' => $chat]);
    return ['chat' => $chat];
}

/** Lesebestätigung: alles bis zur Nachricht $message_id ist gelesen. */
function api_chats_read(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    $m = require_member($chatId, $me['id']);
    $max = (int) val('SELECT COALESCE(MAX(id), 0) FROM fk_messages WHERE chat_id = ?', [$chatId]);
    $upTo = min($max, max(0, int_in($in, 'message_id', $max)));
    if ($upTo > (int) $m['last_read_id']) {
        q(
            'UPDATE fk_chat_members SET last_read_id = ?, last_delivered_id = GREATEST(last_delivered_id, ?) WHERE chat_id = ? AND user_id = ?',
            [$upTo, $upTo, $chatId, $me['id']]
        );
        emit(chat_member_ids($chatId), 'receipt', [
            'chat_id'   => $chatId,
            'user_id'   => $me['id'],
            'read'      => $upTo,
            'delivered' => max($upTo, (int) $m['last_delivered_id']),
        ]);
    }
    return ['ok' => true];
}

/** Chatverlauf nur für mich leeren. */
function api_chats_clear(): array
{
    $me = require_user();
    $chatId = int_in(input(), 'chat_id');
    require_member($chatId, $me['id']);
    $max = (int) val('SELECT COALESCE(MAX(id), 0) FROM fk_messages WHERE chat_id = ?', [$chatId]);
    q(
        'UPDATE fk_chat_members SET cleared_before_id = ?, last_read_id = GREATEST(last_read_id, ?), last_delivered_id = GREATEST(last_delivered_id, ?)
          WHERE chat_id = ? AND user_id = ?',
        [$max, $max, $max, $chatId, $me['id']]
    );
    $chat = chats_payload($me['id'], $chatId)[0];
    emit([$me['id']], 'chat_cleared', ['chat' => $chat]);
    return ['chat' => $chat];
}

/** Medienübersicht eines Chats (Fotos, Videos, Dateien). */
function api_chats_media(): array
{
    $me = require_user();
    $chatId = int_in(input(), 'chat_id');
    $m = require_member($chatId, $me['id']);
    $msgRows = rows(
        "SELECT m.* FROM fk_messages m
          WHERE m.chat_id = ? AND m.id > ? AND m.deleted_at IS NULL AND m.type IN ('image','video','file')
            AND NOT EXISTS (SELECT 1 FROM fk_hidden h WHERE h.message_id = m.id AND h.user_id = ?)
          ORDER BY m.id DESC LIMIT 300",
        [$chatId, (int) $m['cleared_before_id'], $me['id']]
    );
    return ['messages' => messages_payload($msgRows, $me['id'])];
}
