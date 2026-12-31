<?php
/**
 * Funkkreis – Benachrichtigungen außerhalb der geöffneten App.
 *
 * 1. Texte für Benachrichtigungen (add_notification_texts)
 * 2. Web-Push: Benachrichtigungen für Browser und für die Web-App auf dem
 *    iPhone-Home-Bildschirm (ab iOS 16.4), auch wenn die App geschlossen ist.
 *
 * Web-Push in Kürze: Der Browser meldet sich bei seinem Hersteller (Apple,
 * Google, Mozilla) für Benachrichtigungen an und nennt uns eine Adresse
 * ("endpoint") samt zwei Schlüsseln. Wir verschlüsseln den Text mit diesen
 * Schlüsseln und schicken ihn an die Adresse; der Zustelldienst reicht ihn an
 * das Gerät weiter, kann ihn aber nicht lesen. Dass die Nachricht von uns
 * stammt, belegt eine Signatur mit unserem eigenen Schlüsselpaar (VAPID),
 * das beim ersten Gebrauch automatisch erzeugt wird.
 *
 * Benötigt die PHP-Erweiterungen openssl und curl; fehlen sie, bleibt
 * Web-Push einfach abgeschaltet.
 */

/**
 * Ergänzt Ereignisse um fertige Texte für Benachrichtigungen (Titel, Text,
 * stumm ja/nein) aus Sicht eines bestimmten Benutzers. Genutzt vom
 * Android-Hintergrunddienst und vom Web-Push.
 */
function add_notification_texts(array $events, int $uid): array
{
    $users = [];
    foreach (rows('SELECT id, display_name FROM fk_users') as $u) {
        $users[(int) $u['id']] = $u['display_name'];
    }
    $chatCache = [];
    $chatInfo = function (int $chatId) use (&$chatCache, $uid) {
        if (!isset($chatCache[$chatId])) {
            $chatCache[$chatId] = row(
                'SELECT c.type, c.title, cm.muted, cm.ptt_listen FROM fk_chats c
                   JOIN fk_chat_members cm ON cm.chat_id = c.id AND cm.user_id = ? WHERE c.id = ?',
                [$uid, $chatId]
            ) ?: ['type' => 'direct', 'title' => '', 'muted' => 1, 'ptt_listen' => 0];
        }
        return $chatCache[$chatId];
    };

    foreach ($events as &$e) {
        $d = $e['data'];
        if ($e['type'] === 'message' && isset($d['message'])) {
            $m = $d['message'];
            $c = $chatInfo((int) $m['chat_id']);
            $sender = $users[(int) $m['sender_id']] ?? 'Jemand';
            $own = (int) $m['sender_id'] === $uid;
            $quiet = $own || $m['type'] === 'system' || $c['muted'];
            if ($m['type'] === 'call') {
                $missed = ($m['meta']['status'] ?? '') === 'missed';
                $quiet = $quiet || !$missed;
                $group = !empty($m['meta']['group']);
                $text = $missed ? ($group ? '📞 Verpasster Gruppenanruf' : '📞 Verpasster Anruf') : ($group ? '📞 Gruppenanruf' : '📞 Anruf');
            } else {
                $text = message_preview($m);
            }
            $e['notify'] = [
                'chat_id' => (int) $m['chat_id'],
                'title'   => $c['type'] === 'group' ? $c['title'] : $sender,
                'text'    => $c['type'] === 'group' ? $sender . ': ' . $text : $text,
                'silent'  => (bool) $quiet,
                'ptt'     => $m['type'] === 'ptt',
            ];
        } elseif ($e['type'] === 'ptt_start') {
            $c = $chatInfo((int) $d['chat_id']);
            $sender = $users[(int) $d['user_id']] ?? 'Jemand';
            $e['notify'] = [
                'chat_id' => (int) $d['chat_id'],
                'title'   => $c['type'] === 'group' ? $c['title'] : $sender,
                'text'    => '📻 ' . $sender . ' funkt …',
                'silent'  => !$c['ptt_listen'] || $c['muted'],
            ];
        } elseif ($e['type'] === 'ptt_end') {
            $c = $chatInfo((int) $d['chat_id']);
            $e['notify'] = ['chat_id' => (int) $d['chat_id'], 'silent' => !$c['ptt_listen'] || $c['muted']];
        } elseif ($e['type'] === 'call_invite' && isset($d['call'])) {
            $caller = $users[(int) $d['call']['caller_id']] ?? 'Jemand';
            $video = !empty($d['call']['video']);
            if (!empty($d['call']['group'])) {
                // Gruppenanruf: Titel ist die Gruppe; stummgeschaltete Gruppen klingeln nicht
                $c = $chatInfo((int) $d['call']['chat_id']);
                $e['notify'] = [
                    'chat_id' => (int) $d['call']['chat_id'],
                    'title'   => $c['title'] !== '' ? $c['title'] : 'Gruppenanruf',
                    'text'    => $caller . ' startet einen ' . ($video ? 'Gruppen-Videoanruf' : 'Gruppenanruf'),
                    'silent'  => (bool) $c['muted'],
                ];
            } else {
                $e['notify'] = [
                    'chat_id' => (int) $d['call']['chat_id'],
                    'title'   => $caller,
                    'text'    => $video ? 'Eingehender Videoanruf' : 'Eingehender Anruf',
                    'silent'  => false,
                ];
            }
        }
    }
    unset($e);
    return $events;
}

// ---------------------------------------------------------------------------
// Web-Push: Hilfsfunktionen
// ---------------------------------------------------------------------------

/** Zustelldienste der Browser-Hersteller, an die wir Benachrichtigungen schicken dürfen. */
const FK_PUSH_HOSTS = ['push.apple.com', 'fcm.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com'];

/** So lange nach dem letzten Lebenszeichen gilt ein Gerät noch als "schaut gerade in die App". */
const FK_PUSH_VISIBLE_MS = 20000;

function b64u(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function b64u_dec(string $text): string
{
    $bin = base64_decode(strtr($text, '-_', '+/'), true);
    return $bin === false ? '' : $bin;
}

function push_supported(): bool
{
    static $ok = null;
    if ($ok === null) {
        $ok = function_exists('openssl_pkey_derive') && function_exists('curl_multi_init') && function_exists('hash_hkdf')
            && in_array('prime256v1', openssl_get_curve_names(), true)
            && in_array('aes-128-gcm', openssl_get_cipher_methods(), true);
    }
    return $ok;
}

/** Öffentlicher Punkt eines EC-Schlüssels in der Kurzform des Web-Push (65 Bytes). */
function ec_public_raw($key): string
{
    $d = openssl_pkey_get_details($key);
    return "\x04" . str_pad($d['ec']['x'], 32, "\0", STR_PAD_LEFT) . str_pad($d['ec']['y'], 32, "\0", STR_PAD_LEFT);
}

/** Macht aus den 65 Bytes des Browsers einen Schlüssel, mit dem OpenSSL rechnen kann. */
function ec_public_from_raw(string $raw)
{
    $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $raw;
    $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
    return openssl_pkey_get_public($pem);
}

/**
 * Unser eigenes Schlüsselpaar (VAPID). Wird beim ersten Aufruf erzeugt und in
 * fk_settings abgelegt. Rückgabe: ['public' => für den Browser, 'private' => PEM] oder null.
 */
function push_keys(): ?array
{
    static $keys = false;
    if ($keys !== false) {
        return $keys;
    }
    $keys = null;
    if (!push_supported()) {
        return null;
    }
    $pem = setting('vapid_private');
    $pub = setting('vapid_public');
    if (!$pem || !$pub) {
        $key = @openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
        if (!$key || !openssl_pkey_export($key, $pem)) {
            return null;
        }
        $pub = b64u(ec_public_raw($key));
        set_setting('vapid_private', $pem);
        set_setting('vapid_public', $pub);
    }
    $keys = ['public' => $pub, 'private' => $pem];
    return $keys;
}

/** Zusätzliche erlaubte Zustell-Adressen aus der Konfiguration (nur für Tests gedacht). */
function push_extra_hosts(): array
{
    $extra = cfg('push_hosts', []);
    return is_array($extra) ? $extra : [];
}

/** Darf an diese Adresse gesendet werden? Verhindert, dass jemand den Server fremde Adressen aufrufen lässt. */
function push_endpoint_allowed(string $url): bool
{
    $p = parse_url($url);
    if (!$p || empty($p['host']) || strlen($url) > 1000) {
        return false;
    }
    $host = strtolower($p['host']);
    $hostPort = $host . (isset($p['port']) ? ':' . $p['port'] : '');
    if (in_array($hostPort, push_extra_hosts(), true)) {
        return true;
    }
    if (($p['scheme'] ?? '') !== 'https' || isset($p['port']) && (int) $p['port'] !== 443) {
        return false;
    }
    foreach (FK_PUSH_HOSTS as $allowed) {
        if ($host === $allowed || substr($host, -strlen('.' . $allowed)) === '.' . $allowed) {
            return true;
        }
    }
    return false;
}

/** ECDSA-Signatur von OpenSSL (DER) in die im Web übliche Form bringen (r und s je 32 Bytes). */
function der_signature_to_raw(string $der): string
{
    $pos = 2;
    if (ord($der[1]) & 0x80) {
        $pos += ord($der[1]) & 0x7F;
    }
    $out = '';
    for ($i = 0; $i < 2; $i++) {
        $len = ord($der[$pos + 1]);
        $int = ltrim(substr($der, $pos + 2, $len), "\0");
        $out .= str_pad($int, 32, "\0", STR_PAD_LEFT);
        $pos += 2 + $len;
    }
    return $out;
}

/** Inhalt des Authorization-Headers (VAPID) für einen Zustelldienst. */
function push_vapid_header(string $endpoint): ?string
{
    static $cache = [];
    $keys = push_keys();
    $p = parse_url($endpoint);
    if (!$keys || !$p) {
        return null;
    }
    $aud = $p['scheme'] . '://' . $p['host'] . (isset($p['port']) ? ':' . $p['port'] : '');
    if (!isset($cache[$aud])) {
        $contact = (string) cfg('push_contact', '');
        if ($contact === '') {
            $host = (string) ($_SERVER['HTTP_HOST'] ?? 'localhost');
            $contact = is_https() ? 'https://' . $host . base_path() : 'mailto:webmaster@' . preg_replace('/:\d+$/', '', $host);
        }
        $head = b64u('{"typ":"JWT","alg":"ES256"}');
        $body = b64u(json_encode(['aud' => $aud, 'exp' => time() + 12 * 3600, 'sub' => $contact], JSON_UNESCAPED_SLASHES));
        if (!openssl_sign($head . '.' . $body, $sig, $keys['private'], OPENSSL_ALGO_SHA256)) {
            return null;
        }
        $cache[$aud] = 'vapid t=' . $head . '.' . $body . '.' . b64u(der_signature_to_raw($sig)) . ', k=' . $keys['public'];
    }
    return $cache[$aud];
}

/**
 * Verschlüsselt den Text für genau ein Gerät (RFC 8291, Verfahren "aes128gcm").
 * $p256dh und $auth sind die beiden Schlüssel, die der Browser bei der Anmeldung nennt.
 */
function push_encrypt(string $payload, string $p256dh, string $auth): ?string
{
    $uaPublic = b64u_dec($p256dh);
    $authSecret = b64u_dec($auth);
    if (strlen($uaPublic) !== 65 || strlen($authSecret) < 16) {
        return null;
    }
    $peer = ec_public_from_raw($uaPublic);
    $local = openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
    if (!$peer || !$local) {
        return null;
    }
    $shared = openssl_pkey_derive($peer, $local, 32);
    if ($shared === false) {
        return null;
    }
    $asPublic = ec_public_raw($local);
    $ikm = hash_hkdf('sha256', $shared, 32, "WebPush: info\0" . $uaPublic . $asPublic, $authSecret);
    $salt = random_bytes(16);
    $key = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
    $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);
    $cipher = openssl_encrypt($payload . "\x02", 'aes-128-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag);
    if ($cipher === false) {
        return null;
    }
    return $salt . pack('N', 4096) . chr(65) . $asPublic . $cipher . $tag;
}

// ---------------------------------------------------------------------------
// Web-Push: Benachrichtigungen einreihen und nach der Antwort versenden
// ---------------------------------------------------------------------------

/** Warteschlange der in dieser Anfrage anfallenden Benachrichtigungen. */
function &push_queue(): array
{
    static $queue = [];
    return $queue;
}

function push_pending(): bool
{
    return count(push_queue()) > 0;
}

/**
 * Wird von emit() für jedes Ereignis aufgerufen. Reiht für alle Empfänger,
 * die gerade NICHT in die App schauen, eine Benachrichtigung ein.
 */
function push_event(array $userIds, string $type, array $payload): void
{
    if (!in_array($type, ['message', 'ptt_start', 'call_invite'], true) || !$userIds || !push_supported()) {
        return;
    }
    try {
        $params = $userIds;
        $params[] = now_ms() - FK_PUSH_VISIBLE_MS;
        $subs = rows(
            'SELECT p.* FROM fk_push_subs p JOIN fk_sessions s ON s.id = p.session_id AND s.user_id = p.user_id
              WHERE p.user_id IN (' . marks($userIds) . ') AND p.visible_at < ?',
            $params
        );
        if (!$subs) {
            return;
        }
        $notes = [];
        foreach ($subs as $sub) {
            $uid = (int) $sub['user_id'];
            if (!array_key_exists($uid, $notes)) {
                $ev = add_notification_texts([['id' => 0, 'type' => $type, 'data' => $payload]], $uid)[0];
                $n = $ev['notify'] ?? null;
                $notes[$uid] = ($n && empty($n['silent']) && isset($n['title'])) ? [
                    'title'   => $n['title'],
                    'body'    => $n['text'],
                    'chat_id' => (int) $n['chat_id'],
                    'tag'     => $type === 'call_invite' ? 'fk-call' : 'fk-chat-' . (int) $n['chat_id'],
                    'kind'    => $type,
                ] : null;
            }
            if ($notes[$uid]) {
                $queue = &push_queue();
                if (!$queue) {
                    register_shutdown_function('push_flush');
                }
                $queue[] = ['sub' => $sub, 'note' => $notes[$uid], 'ttl' => $type === 'message' ? 86400 : 45];
                unset($queue);
            }
        }
    } catch (Throwable $e) {
        // Benachrichtigungen dürfen das Senden einer Nachricht nie verhindern
        error_log('Funkkreis Push: ' . $e->getMessage());
    }
}

/**
 * Verschickt die eingereihten Benachrichtigungen. Läuft erst, nachdem die
 * Antwort an die App draußen ist, damit das Senden nicht langsamer wird.
 */
function push_flush(): void
{
    $queue = &push_queue();
    $jobs = $queue;
    $queue = [];
    unset($queue);
    if (!$jobs || !push_keys()) {
        return;
    }
    if (function_exists('fastcgi_finish_request')) {
        @fastcgi_finish_request();
    }
    ignore_user_abort(true);
    @set_time_limit(25);
    try {
        $multi = curl_multi_init();
        $handles = [];
        foreach ($jobs as $i => $job) {
            $sub = $job['sub'];
            $body = push_encrypt(json_encode($job['note'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $sub['p256dh'], $sub['auth']);
            $auth = push_vapid_header($sub['endpoint']);
            if ($body === null || $auth === null || !push_endpoint_allowed($sub['endpoint'])) {
                continue;
            }
            $ch = curl_init($sub['endpoint']);
            curl_setopt_array($ch, [
                CURLOPT_POST           => true,
                CURLOPT_POSTFIELDS     => $body,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 5,
                CURLOPT_TIMEOUT        => 10,
                CURLOPT_HTTPHEADER     => [
                    'Content-Type: application/octet-stream',
                    'Content-Encoding: aes128gcm',
                    'TTL: ' . (int) $job['ttl'],
                    'Urgency: high',
                    'Authorization: ' . $auth,
                ],
            ]);
            curl_multi_add_handle($multi, $ch);
            $handles[$i] = $ch;
        }
        do {
            $status = curl_multi_exec($multi, $running);
            if ($running) {
                curl_multi_select($multi, 1.0);
            }
        } while ($running && $status === CURLM_OK);

        foreach ($handles as $i => $ch) {
            $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
            // 404/410: Das Gerät hat sich abgemeldet. 400/403: unser Schlüssel passt nicht (mehr).
            if (in_array($code, [400, 403, 404, 410], true)) {
                q('DELETE FROM fk_push_subs WHERE id = ?', [$jobs[$i]['sub']['id']]);
            }
            curl_multi_remove_handle($multi, $ch);
            curl_close($ch);
        }
        curl_multi_close($multi);
    } catch (Throwable $e) {
        error_log('Funkkreis Push: ' . $e->getMessage());
    }
}

/** Vermerkt, dass ein Gerät (eine Sitzung) gerade in die App schaut – dann braucht es keine Benachrichtigung. */
function push_mark_visible(int $sessionId, bool $visible): void
{
    try {
        q('UPDATE fk_push_subs SET visible_at = ? WHERE session_id = ?', [$visible ? now_ms() : 0, $sessionId]);
    } catch (Throwable $e) {
        // Tabelle fehlt nur kurz während eines Updates
    }
}
