<?php
/**
 * Funkkreis – Registrierung, Anmeldung, Abmeldung.
 */

function normalize_username(string $u): string
{
    return strtolower(trim($u));
}

function validate_password(string $pw): void
{
    if (strlen($pw) < 8) {
        fail('password', 'Das Passwort muss mindestens 8 Zeichen lang sein.');
    }
    if (strlen($pw) > 200) {
        fail('password', 'Das Passwort ist zu lang.');
    }
}

/** Registrierung. Der allererste Benutzer wird Administrator und braucht keinen Einladungscode. */
function api_auth_register(): array
{
    ensure_schema();
    check_login_throttle();
    $in = input();
    $username = normalize_username(str_in($in, 'username', 32));
    $name = str_in($in, 'name', 64);
    $password = (string) ($in['password'] ?? '');
    $invite = str_in($in, 'invite', 64);

    if (!preg_match('/^[a-z0-9._-]{3,32}$/', $username)) {
        fail('username', 'Benutzername: 3–32 Zeichen, nur Kleinbuchstaben, Ziffern, Punkt, Minus und Unterstrich.');
    }
    if ($name === '') {
        fail('name', 'Bitte einen Anzeigenamen eingeben.');
    }
    validate_password($password);

    $first = ((int) val('SELECT COUNT(*) FROM fk_users')) === 0;
    if (!$first) {
        $code = (string) setting('invite_code', '');
        if ($code === '' || !hash_equals($code, $invite)) {
            note_login_failure();
            fail('invite', 'Der Einladungscode stimmt nicht. Bitte beim Administrator nachfragen.', 403);
        }
    }
    if (val('SELECT 1 FROM fk_users WHERE username = ?', [$username])) {
        fail('username_taken', 'Dieser Benutzername ist bereits vergeben.');
    }

    $now = now_ms();
    try {
        $id = insert(
            'INSERT INTO fk_users (username, display_name, password_hash, is_admin, last_seen, created_at) VALUES (?,?,?,?,?,?)',
            [$username, $name, password_hash($password, PASSWORD_DEFAULT), $first ? 1 : 0, 0, $now]
        );
    } catch (PDOException $e) {
        fail('username_taken', 'Dieser Benutzername ist bereits vergeben.');
    }
    if ($first) {
        set_setting('invite_code', strtoupper(bin2hex(random_bytes(4))));
    }
    create_session($id, str_in($in, 'device', 120));
    emit(all_user_ids(), 'user', ['user' => user_payload(user_by_id($id))]);
    return ['ok' => true, 'first' => $first];
}

function api_auth_login(): array
{
    ensure_schema();
    check_login_throttle();
    $in = input();
    $username = normalize_username(str_in($in, 'username', 32));
    $password = (string) ($in['password'] ?? '');

    $u = row('SELECT * FROM fk_users WHERE username = ?', [$username]);
    // Auch bei unbekanntem Benutzer einen Hash prüfen, damit die Antwortzeit nichts verrät
    $hash = $u ? $u['password_hash'] : '$2y$10$fpFQVQMio0fUObLJwN1TIOuAC26vka2SoK8RBlYHM2g2fDcufrqZ.';
    $ok = password_verify($password, $hash);
    if (!$u || !$ok) {
        note_login_failure();
        fail('login', 'Benutzername oder Passwort ist falsch.', 401);
    }
    if (empty($u['is_active'])) {
        fail('inactive', 'Dieses Konto wurde deaktiviert.', 403);
    }
    if (password_needs_rehash($u['password_hash'], PASSWORD_DEFAULT)) {
        q('UPDATE fk_users SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), $u['id']]);
    }
    create_session((int) $u['id'], str_in($in, 'device', 120));
    return ['ok' => true];
}

function api_auth_logout(): array
{
    destroy_session();
    return ['ok' => true];
}

/** Eigenes Passwort ändern; alle anderen Geräte werden abgemeldet. */
function api_auth_password(): array
{
    $me = require_user();
    $in = input();
    $old = (string) ($in['old'] ?? '');
    $new = (string) ($in['new'] ?? '');
    if (!password_verify($old, $me['password_hash'])) {
        note_login_failure();
        fail('password_wrong', 'Das aktuelle Passwort stimmt nicht.', 403);
    }
    validate_password($new);
    q('UPDATE fk_users SET password_hash = ? WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $me['id']]);
    q('DELETE FROM fk_sessions WHERE user_id = ? AND id <> ?', [$me['id'], $me['session_id']]);
    return ['ok' => true];
}

/** Liste der angemeldeten Geräte. */
function api_auth_sessions(): array
{
    $me = require_user();
    $list = [];
    foreach (rows('SELECT id, device, created_at, last_used_at FROM fk_sessions WHERE user_id = ? ORDER BY last_used_at DESC', [$me['id']]) as $s) {
        $list[] = [
            'id'      => (int) $s['id'],
            'device'  => $s['device'],
            'created' => (int) $s['created_at'],
            'used'    => (int) $s['last_used_at'],
            'current' => (int) $s['id'] === $me['session_id'],
        ];
    }
    return ['sessions' => $list];
}

/** Ein anderes Gerät abmelden. */
function api_auth_revoke(): array
{
    $me = require_user();
    $id = int_in(input(), 'id');
    q('DELETE FROM fk_sessions WHERE id = ? AND user_id = ?', [$id, $me['id']]);
    return ['ok' => true];
}
