<?php
/**
 * Funkkreis – Verwaltung (nur Administratoren): Benutzer, Einladungscode.
 */

function api_admin_overview(): array
{
    require_admin();
    $users = [];
    foreach (rows('SELECT u.*, (SELECT COUNT(*) FROM fk_sessions s WHERE s.user_id = u.id) AS devices FROM fk_users u ORDER BY u.display_name') as $u) {
        $p = user_payload($u);
        $p['devices'] = (int) $u['devices'];
        $p['created'] = (int) $u['created_at'];
        $users[] = $p;
    }
    return [
        'users'       => $users,
        'invite_code' => (string) setting('invite_code', ''),
        'stats'       => [
            'messages' => (int) val('SELECT COUNT(*) FROM fk_messages'),
            'chats'    => (int) val('SELECT COUNT(*) FROM fk_chats'),
            'files'    => (int) val("SELECT COUNT(*) FROM fk_files WHERE status = 'ready'"),
            'bytes'    => (int) val("SELECT COALESCE(SUM(size), 0) FROM fk_files WHERE status = 'ready'"),
        ],
    ];
}

/** Einladungscode ändern. Leer = niemand kann sich mehr selbst registrieren. */
function api_admin_invite(): array
{
    require_admin();
    $in = input();
    if (bool_in($in, 'generate')) {
        $code = strtoupper(bin2hex(random_bytes(4)));
    } else {
        $code = str_in($in, 'code', 64);
    }
    set_setting('invite_code', $code);
    return ['invite_code' => $code];
}

function admin_target(int $id, array $me): array
{
    $u = user_by_id($id);
    if (!$u) {
        fail('user', 'Benutzer nicht gefunden.', 404);
    }
    if ((int) $u['id'] === $me['id']) {
        fail('self', 'Das geht nicht mit dem eigenen Konto.');
    }
    return $u;
}

/** Benutzer sperren oder wieder freischalten. Gesperrte werden überall abgemeldet. */
function api_admin_active(): array
{
    $me = require_admin();
    $in = input();
    $u = admin_target(int_in($in, 'user_id'), $me);
    $active = bool_in($in, 'active');
    q('UPDATE fk_users SET is_active = ? WHERE id = ?', [$active ? 1 : 0, $u['id']]);
    if (!$active) {
        q('DELETE FROM fk_sessions WHERE user_id = ?', [$u['id']]);
    }
    emit(all_user_ids(), 'user', ['user' => user_payload(user_by_id((int) $u['id']))]);
    return ['ok' => true];
}

/** Administrator-Rechte vergeben oder entziehen. */
function api_admin_role(): array
{
    $me = require_admin();
    $in = input();
    $u = admin_target(int_in($in, 'user_id'), $me);
    q('UPDATE fk_users SET is_admin = ? WHERE id = ?', [bool_in($in, 'admin') ? 1 : 0, $u['id']]);
    emit(all_user_ids(), 'user', ['user' => user_payload(user_by_id((int) $u['id']))]);
    return ['ok' => true];
}

/** Neues Passwort für einen Benutzer setzen (z. B. wenn es vergessen wurde). */
function api_admin_password(): array
{
    $me = require_admin();
    $in = input();
    $u = admin_target(int_in($in, 'user_id'), $me);
    $pw = (string) ($in['password'] ?? '');
    if (strlen($pw) < 8) {
        fail('password', 'Das Passwort muss mindestens 8 Zeichen lang sein.');
    }
    q('UPDATE fk_users SET password_hash = ? WHERE id = ?', [password_hash($pw, PASSWORD_DEFAULT), $u['id']]);
    q('DELETE FROM fk_sessions WHERE user_id = ?', [$u['id']]);
    return ['ok' => true];
}
