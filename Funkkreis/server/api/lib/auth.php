<?php
/**
 * Funkkreis – Anmeldung und Sitzungen.
 *
 * Die Sitzung steckt in einem HttpOnly-Cookie (für JavaScript nicht lesbar).
 * In der Datenbank liegt nur der SHA-256-Hash des Tokens.
 */

/** Liefert die aktuelle Sitzung (inkl. Benutzer) oder null. */
function auth(): ?array
{
    static $done = false, $auth = null;
    if ($done) {
        return $auth;
    }
    $done = true;
    $token = (string) ($_COOKIE[FK_COOKIE] ?? '');
    if (!preg_match('/^[a-f0-9]{64}$/', $token)) {
        return null;
    }
    $r = row(
        'SELECT s.id AS session_id, s.last_used_at, u.*
           FROM fk_sessions s JOIN fk_users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND u.is_active = 1',
        [hash('sha256', $token)]
    );
    if (!$r) {
        return null;
    }
    $now = now_ms();
    if ($now - (int) $r['last_used_at'] > (int) cfg('session_days') * 86400 * 1000) {
        q('DELETE FROM fk_sessions WHERE id = ?', [$r['session_id']]);      // zu lange unbenutzt
        return null;
    }
    if ($now - (int) $r['last_used_at'] > 300000) {
        q('UPDATE fk_sessions SET last_used_at = ? WHERE id = ?', [$now, $r['session_id']]);
    }
    $r['id'] = (int) $r['id'];
    $r['session_id'] = (int) $r['session_id'];
    $auth = $r;
    return $auth;
}

/** Bricht mit 401 ab, wenn niemand angemeldet ist. */
function require_user(): array
{
    $a = auth();
    if (!$a) {
        fail('auth', 'Bitte neu anmelden.', 401);
    }
    return $a;
}

function require_admin(): array
{
    $a = require_user();
    if (empty($a['is_admin'])) {
        fail('forbidden', 'Nur für Administratoren.', 403);
    }
    return $a;
}

function create_session(int $userId, string $device): void
{
    $token = bin2hex(random_bytes(32));
    $now = now_ms();
    q(
        'INSERT INTO fk_sessions (user_id, token_hash, device, created_at, last_used_at) VALUES (?,?,?,?,?)',
        [$userId, hash('sha256', $token), mb_substr($device, 0, 120), $now, $now]
    );
    send_session_cookie($token, time() + (int) cfg('session_days') * 86400);
}

function send_session_cookie(string $token, int $expires): void
{
    setcookie(FK_COOKIE, $token, [
        'expires'  => $expires,
        'path'     => base_path(),
        'secure'   => is_https(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

function destroy_session(): void
{
    $a = auth();
    if ($a) {
        q('DELETE FROM fk_sessions WHERE id = ?', [$a['session_id']]);
        q('DELETE FROM fk_push_subs WHERE session_id = ?', [$a['session_id']]);
    }
    send_session_cookie('', time() - 3600);
}

/**
 * Schutz gegen fremde Webseiten (CSRF): Schreibende Anfragen müssen den
 * Header X-Requested-With tragen (kann ein fremdes Formular nicht setzen)
 * und dürfen nicht von einer anderen Herkunft stammen.
 */
function check_csrf(): void
{
    if (empty($_SERVER['HTTP_X_REQUESTED_WITH'])) {
        fail('csrf', 'Ungültige Anfrage.', 403);
    }
    $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '' && $origin !== 'null') {
        $oh = parse_url($origin, PHP_URL_HOST);
        $op = parse_url($origin, PHP_URL_PORT);
        $originHost = $oh . ($op ? ':' . $op : '');
        // Hinter einem Reverse-Proxy steht der öffentliche Name in X-Forwarded-Host
        $hosts = [(string) ($_SERVER['HTTP_HOST'] ?? '')];
        foreach (explode(',', (string) ($_SERVER['HTTP_X_FORWARDED_HOST'] ?? '')) as $h) {
            if (trim($h) !== '') {
                $hosts[] = trim($h);
            }
        }
        $match = false;
        foreach ($hosts as $host) {
            if (strcasecmp($originHost, $host) === 0 || strcasecmp((string) $oh, $host) === 0) {
                $match = true;
            }
        }
        if (!$match) {
            fail('csrf', 'Ungültige Herkunft der Anfrage.', 403);
        }
    }
}

/** Bremst Passwort-Raten: höchstens 12 Fehlversuche je IP in 10 Minuten. */
function check_login_throttle(): void
{
    $n = (int) val(
        'SELECT COUNT(*) FROM fk_login_attempts WHERE ip = ? AND created_at > ?',
        [client_ip(), now_ms() - 600000]
    );
    if ($n >= 12) {
        fail('throttled', 'Zu viele Fehlversuche. Bitte in einigen Minuten erneut versuchen.', 429);
    }
}

function note_login_failure(): void
{
    q('INSERT INTO fk_login_attempts (ip, created_at) VALUES (?, ?)', [client_ip(), now_ms()]);
}
