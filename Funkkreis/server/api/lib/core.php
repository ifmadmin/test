<?php
/**
 * Funkkreis – Kernfunktionen: Konfiguration, Datenbank, Ein-/Ausgabe.
 */

define('FK_VERSION', (string) (require __DIR__ . '/../version.php'));
const FK_SCHEMA  = 3;
const FK_COOKIE  = 'fk_session';

// ---------------------------------------------------------------------------
// Ausgabe
// ---------------------------------------------------------------------------

/** Gibt JSON aus und beendet das Skript. */
function json_out($data, int $http = 200): void
{
    if (!headers_sent()) {
        http_response_code($http);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
    }
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    // Stehen noch Push-Benachrichtigungen an, die Antwort jetzt schon vollständig abschicken:
    // sie werden erst danach versendet (siehe push_flush), die App soll darauf nicht warten.
    $pushing = function_exists('push_pending') && push_pending();
    if ($pushing && !headers_sent() && !ini_get('zlib.output_compression')) {
        header('Content-Length: ' . strlen($json));
    }
    echo $json;
    if ($pushing) {
        while (ob_get_level() > 0) {
            ob_end_flush();
        }
        flush();
    }
    exit;
}

/** Bricht mit einer Fehlermeldung ab. $code ist maschinenlesbar, $msg für Menschen. */
function fail(string $code, string $msg, int $http = 400, array $extra = []): void
{
    json_out(['error' => $code, 'message' => $msg] + $extra, $http);
}

// ---------------------------------------------------------------------------
// Konfiguration
// ---------------------------------------------------------------------------

function cfg(?string $key = null, $default = null)
{
    static $c = null;
    if ($c === null) {
        $file = __DIR__ . '/../config.php';
        if (!is_file($file)) {
            fail('config_missing', 'Die Datei api/config.php fehlt. Bitte api/config.sample.php kopieren und anpassen.', 500);
        }
        $c = require $file;
        if (!is_array($c)) {
            fail('config_invalid', 'api/config.php muss ein Array zurückgeben.', 500);
        }
        $c += [
            'app_name'          => 'Funkkreis',
            'storage_dir'       => __DIR__ . '/../../storage',
            'max_upload_mb'     => 200,
            'poll_timeout'      => 25,
            'poll_interval_ms'  => 300,
            'short_poll_ms'     => 2500,
            'ice_servers'       => [],
            'session_days'      => 180,
            'ptt_max_seconds'   => 120,
            'voice_max_seconds' => 600,
            'call_max_participants' => 8,
            'apk_file'          => 'funkkreis.apk',
            'push_contact'      => '',
            'push_hosts'        => [],
            'debug'             => false,
        ];
    }
    if ($key === null) {
        return $c;
    }
    return $c[$key] ?? $default;
}

function now_ms(): int
{
    return (int) floor(microtime(true) * 1000);
}

// ---------------------------------------------------------------------------
// Datenbank (PDO, ausschließlich Prepared Statements)
// ---------------------------------------------------------------------------

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $d = cfg('db');
        $dsn = sprintf(
            'mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4',
            $d['host'] ?? 'localhost',
            (int) ($d['port'] ?? 3306),
            $d['name'] ?? ''
        );
        try {
            $pdo = new PDO($dsn, $d['user'] ?? '', $d['pass'] ?? '', [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => false,
            ]);
        } catch (PDOException $e) {
            error_log('Funkkreis DB: ' . $e->getMessage());
            fail('db_connect', 'Keine Verbindung zur Datenbank. Bitte Zugangsdaten in api/config.php prüfen.', 500);
        }
    }
    return $pdo;
}

function q(string $sql, array $params = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($params);
    return $st;
}

function row(string $sql, array $params = []): ?array
{
    $r = q($sql, $params)->fetch();
    return $r === false ? null : $r;
}

function rows(string $sql, array $params = []): array
{
    return q($sql, $params)->fetchAll();
}

function val(string $sql, array $params = [])
{
    $v = q($sql, $params)->fetchColumn();
    return $v === false ? null : $v;
}

/** INSERT ausführen und neue ID zurückgeben. */
function insert(string $sql, array $params = []): int
{
    q($sql, $params);
    return (int) db()->lastInsertId();
}

/** "?,?,?" für IN-Listen. */
function marks(array $list): string
{
    return implode(',', array_fill(0, count($list), '?'));
}

/** Liste eindeutiger positiver Ganzzahlen. */
function int_list($list): array
{
    if (!is_array($list)) {
        return [];
    }
    $out = [];
    foreach ($list as $v) {
        $i = (int) $v;
        if ($i > 0) {
            $out[$i] = $i;
        }
    }
    return array_values($out);
}

// ---------------------------------------------------------------------------
// Einstellungen in der Datenbank
// ---------------------------------------------------------------------------

function setting(string $key, ?string $default = null): ?string
{
    $v = val('SELECT v FROM fk_settings WHERE k = ?', [$key]);
    return $v === null ? $default : (string) $v;
}

function set_setting(string $key, string $value): void
{
    q('INSERT INTO fk_settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [$key, $value]);
}

/** Legt die Tabellen an, falls sie noch fehlen. */
function ensure_schema(): void
{
    try {
        $v = val("SELECT v FROM fk_settings WHERE k = 'schema_version'");
        if ((int) $v >= FK_SCHEMA) {
            return;
        }
    } catch (PDOException $e) {
        // Tabelle existiert noch nicht -> anlegen
    }
    $sql = file_get_contents(__DIR__ . '/../schema.sql');
    $sql = preg_replace('/^--.*$/m', '', $sql);
    foreach (explode(';', $sql) as $stmt) {
        if (trim($stmt) !== '') {
            db()->exec($stmt);
        }
    }
    set_setting('schema_version', (string) FK_SCHEMA);
}

// ---------------------------------------------------------------------------
// Eingabe
// ---------------------------------------------------------------------------

/** JSON-Body der Anfrage als Array. */
function input(): array
{
    static $in = null;
    if ($in === null) {
        $raw = file_get_contents('php://input');
        $in = json_decode($raw === false ? '' : $raw, true);
        if (!is_array($in)) {
            $in = [];
        }
    }
    return $in;
}

function str_in(array $in, string $key, int $max = 255): string
{
    $v = $in[$key] ?? '';
    if (!is_string($v) && !is_numeric($v)) {
        return '';
    }
    $v = trim((string) $v);
    // Steuerzeichen (außer Zeilenumbruch/Tab) entfernen
    $v = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $v) ?? '';
    if (mb_strlen($v) > $max) {
        $v = mb_substr($v, 0, $max);
    }
    return $v;
}

function int_in(array $in, string $key, int $default = 0): int
{
    return isset($in[$key]) && is_numeric($in[$key]) ? (int) $in[$key] : $default;
}

function bool_in(array $in, string $key): bool
{
    return !empty($in[$key]) && $in[$key] !== 'false' && $in[$key] !== '0';
}

function client_ip(): string
{
    return substr((string) ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0'), 0, 45);
}

/** Basis-Pfad der Installation (für das Cookie), z. B. "/" oder "/chat/". */
function base_path(): string
{
    $script = str_replace('\\', '/', (string) ($_SERVER['SCRIPT_NAME'] ?? '/api/index.php'));
    $dir = dirname(dirname($script));
    $dir = rtrim($dir, '/');
    return $dir . '/';
}

function is_https(): bool
{
    if (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') {
        return true;
    }
    return strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
}

// ---------------------------------------------------------------------------
// Ereignisse (Echtzeit-Warteschlange je Benutzer)
// ---------------------------------------------------------------------------

/** Stellt ein Ereignis für alle genannten Benutzer in die Warteschlange. */
function emit(array $userIds, string $type, array $payload): void
{
    $userIds = int_list($userIds);
    if (!$userIds) {
        return;
    }
    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    $now = now_ms();
    $sql = 'INSERT INTO fk_events (user_id, type, payload, created_at) VALUES ';
    $params = [];
    $parts = [];
    foreach ($userIds as $uid) {
        $parts[] = '(?,?,?,?)';
        array_push($params, $uid, $type, $json, $now);
    }
    // Ereignisse streng nacheinander eintragen. Die Apps merken sich nur die ID des
    // letzten Ereignisses; würden zwei Anfragen gleichzeitig schreiben, könnte eine
    // höhere ID vor einer niedrigeren sichtbar werden und ein Ereignis ginge verloren.
    $lock = event_lock_name();
    $locked = (int) val('SELECT GET_LOCK(?, 5)', [$lock]) === 1;
    try {
        q($sql . implode(',', $parts), $params);
    } finally {
        if ($locked) {
            q('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }
    // Wer gerade nicht in die App schaut, bekommt zusätzlich eine Push-Benachrichtigung
    if (function_exists('push_event')) {
        push_event($userIds, $type, $payload);
    }
}

/** Name der Sperre für emit(); je Datenbank eindeutig, da MySQL-Sperren serverweit gelten. */
function event_lock_name(): string
{
    static $name = null;
    if ($name === null) {
        $name = 'fk_events_' . substr(md5((string) (cfg('db')['name'] ?? '')), 0, 12);
    }
    return $name;
}

/** IDs aller aktiven Benutzer (interner Kreis: jeder kennt jeden). */
function all_user_ids(): array
{
    return array_map('intval', array_column(rows('SELECT id FROM fk_users WHERE is_active = 1'), 'id'));
}

/** Räumt gelegentlich alte Ereignisse und abgebrochene Uploads weg. */
function maybe_cleanup(): void
{
    if (random_int(1, 200) !== 1) {
        return;
    }
    $now = now_ms();
    q('DELETE FROM fk_events WHERE created_at < ?', [$now - 36 * 3600 * 1000]);
    q('DELETE FROM fk_login_attempts WHERE created_at < ?', [$now - 24 * 3600 * 1000]);
    $stale = rows(
        "SELECT f.id, f.storage_name FROM fk_files f
          WHERE f.status = 'uploading' AND f.created_at < ?
            AND NOT EXISTS (SELECT 1 FROM fk_messages m WHERE m.file_id = f.id) LIMIT 50",
        [$now - 24 * 3600 * 1000]
    );
    foreach ($stale as $f) {
        file_remove($f);
    }
    $expire = $now - (int) cfg('session_days') * 86400 * 1000;
    q('DELETE FROM fk_sessions WHERE last_used_at < ?', [$expire]);
    // Push-Anmeldungen von Geräten, die nicht mehr angemeldet sind
    q('DELETE p FROM fk_push_subs p LEFT JOIN fk_sessions s ON s.id = p.session_id WHERE s.id IS NULL');
}
