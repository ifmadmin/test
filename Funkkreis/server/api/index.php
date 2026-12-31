<?php
/**
 * Funkkreis – API-Einstieg.
 *
 * Aufruf:  api/?a=<bereich>.<aktion>      z. B.  api/?a=messages.send
 * Jede Aktion ist eine Funktion  api_<bereich>_<aktion>()  in  actions/<bereich>.php.
 * Daten kommen als JSON im Body und gehen als JSON zurück.
 */

ini_set('display_errors', '0');
error_reporting(E_ALL);

require __DIR__ . '/lib/core.php';
require __DIR__ . '/lib/auth.php';
require __DIR__ . '/lib/model.php';
require __DIR__ . '/lib/notify.php';
require __DIR__ . '/lib/gcall.php';
require __DIR__ . '/lib/apk.php';

set_exception_handler(function (Throwable $e) {
    error_log('Funkkreis: ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    $debug = false;
    try {
        $debug = (bool) cfg('debug');
    } catch (Throwable $ignored) {
    }
    fail('server', $debug ? $e->getMessage() . ' (' . basename($e->getFile()) . ':' . $e->getLine() . ')' : 'Interner Fehler. Bitte später erneut versuchen.', 500);
});

$action = (string) ($_GET['a'] ?? '');
if (!preg_match('/^([a-z]+)\.([a-z_]+)$/', $action, $m)) {
    fail('bad_action', 'Unbekannte Aktion.', 404);
}
[$all, $area, $name] = $m;

// Nur diese Aktionen dürfen per GET aufgerufen werden (sie ändern nichts Wesentliches).
$getAllowed = ['sys.ping', 'sys.poll', 'files.get', 'ptt.stream'];
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'OPTIONS') {
    http_response_code(204);
    exit;
}
if ($method !== 'POST' && !in_array($action, $getAllowed, true)) {
    fail('method', 'Diese Aktion erfordert POST.', 405);
}
if ($method === 'POST') {
    check_csrf();
}

$file = __DIR__ . '/actions/' . $area . '.php';
if (!is_file($file)) {
    fail('bad_action', 'Unbekannte Aktion.', 404);
}
require $file;

// Tabellen anlegen bzw. nach einem Update ergänzen (kostet nur eine winzige Abfrage)
ensure_schema();

$fn = 'api_' . $area . '_' . $name;
if (!function_exists($fn)) {
    fail('bad_action', 'Unbekannte Aktion.', 404);
}

$result = $fn();
json_out($result === null ? ['ok' => true] : $result);
