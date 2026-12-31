<?php
/**
 * Funkkreis – Funk (Walkie-Talkie / Push-to-talk).
 *
 * Solange der Sprecher die Taste hält, schickt sein Gerät alle paar hundert
 * Millisekunden ein Stück Ton (ptt.chunk). Die Zuhörer holen diese Stücke
 * fast zeitgleich wieder ab (ptt.stream) und spielen sie sofort ab – der
 * Funkspruch ist also live zu hören. Nach dem Loslassen wird er als
 * Sprachnachricht in den Chat gestellt.
 *
 * Ein laufender Funkspruch steht in fk_ptt_live und wird über die ID seiner
 * Tondatei (file_id) angesprochen.
 */

const FK_PTT_STALE_MS = 12000;   // so lange ohne neues Tonstück -> Funkspruch gilt als abgerissen

/** Laufender Funkspruch in einem Chat (oder null). Räumt abgerissene auf. */
function active_ptt(int $chatId): ?array
{
    $live = rows(
        'SELECT p.*, f.storage_name FROM fk_ptt_live p JOIN fk_files f ON f.id = p.file_id WHERE p.chat_id = ? ORDER BY p.file_id DESC',
        [$chatId]
    );
    foreach ($live as $p) {
        $path = storage_path($p['storage_name']);
        clearstatcache(true, $path);
        $last = is_file($path) ? filemtime($path) * 1000 + 999 : 0;
        $last = max($last, (int) $p['created_at']);
        if (now_ms() - $last > FK_PTT_STALE_MS) {
            ptt_finalize((int) $p['file_id'], 0, null);
            continue;
        }
        return $p;
    }
    return null;
}

/**
 * Schließt einen Funkspruch ab: gibt die Datei frei und stellt ihn als
 * Nachricht in den Chat. Zu kurze oder leere Funksprüche werden verworfen.
 */
function ptt_finalize(int $fileId, int $duration, ?array $waveform, bool $cancel = false): ?array
{
    $p = row('SELECT * FROM fk_ptt_live WHERE file_id = ?', [$fileId]);
    if (!$p) {
        return null;
    }
    // Nur ein Aufruf darf abschließen (Sender und Aufräumer könnten gleichzeitig kommen)
    if (q("UPDATE fk_files SET status = 'closing' WHERE id = ? AND status = 'uploading'", [$fileId])->rowCount() === 0) {
        return null;
    }
    $chatId = (int) $p['chat_id'];
    $sender = (int) $p['sender_id'];
    $others = array_diff(chat_member_ids($chatId), [$sender]);
    $f = row('SELECT * FROM fk_files WHERE id = ?', [$fileId]);
    $path = storage_path($f['storage_name']);
    clearstatcache(true, $path);
    $size = is_file($path) ? (int) filesize($path) : 0;

    if ($duration <= 0 && $size > 0) {
        // Dauer unbekannt (abgerissen): aus Start und letztem Tonstück schätzen
        $duration = max(0, (int) (filemtime($path) * 1000 - (int) $p['created_at'])) + 500;
    }
    if ($cancel || $size < 600 || $duration < 350) {
        q('DELETE FROM fk_ptt_live WHERE file_id = ?', [$fileId]);
        file_remove($f);
        emit($others, 'ptt_end', ['chat_id' => $chatId, 'file_id' => $fileId, 'user_id' => $sender, 'cancelled' => true]);
        return null;
    }

    q("UPDATE fk_files SET status = 'ready', size = ?, duration = ? WHERE id = ?", [$size, $duration, $fileId]);
    $meta = ['voice' => true];
    if ($waveform) {
        $meta['waveform'] = $waveform;
    }
    // Erst die Nachricht anlegen, dann den Live-Eintrag entfernen: so können
    // Zuhörer den Rest der Aufnahme ohne Lücke weiter abholen.
    $msg = post_message($chatId, $sender, 'ptt', '', $fileId, null, $meta);
    q('DELETE FROM fk_ptt_live WHERE file_id = ?', [$fileId]);
    emit($others, 'ptt_end', ['chat_id' => $chatId, 'file_id' => $fileId, 'user_id' => $sender, 'cancelled' => false]);
    return $msg;
}

/** Funkspruch beginnen (Taste gedrückt). */
function api_ptt_start(): array
{
    $me = require_user();
    $in = input();
    $chatId = int_in($in, 'chat_id');
    require_member($chatId, $me['id']);

    $busy = active_ptt($chatId);
    if ($busy) {
        if ((int) $busy['sender_id'] === $me['id']) {
            // eigener, hängengebliebener Funkspruch (z. B. zweites Gerät) -> abschließen
            ptt_finalize((int) $busy['file_id'], 0, null);
        } else {
            fail('busy', 'Kanal belegt – es funkt gerade jemand.', 409, ['user_id' => (int) $busy['sender_id']]);
        }
    }
    // Format des Senders, z. B. "audio/webm;codecs=opus" oder "audio/mp4;codecs=mp4a.40.2"
    $full = str_in($in, 'mime', 80);
    $mime = trim(explode(';', $full)[0]);
    if (!in_array($mime, ['audio/webm', 'audio/ogg', 'audio/mp4'], true)) {
        $mime = 'audio/webm';
    }
    $codec = preg_match('/codecs\s*=\s*"?([A-Za-z0-9.]{1,20})/', $full, $cm) ? $cm[1] : '';
    $now = now_ms();
    $name = bin2hex(random_bytes(20));
    $fileId = insert(
        "INSERT INTO fk_files (uploader_id, purpose, kind, storage_name, original_name, mime, size, status, created_at)
         VALUES (?, 'message', 'audio', ?, 'Funkspruch', ?, 0, 'uploading', ?)",
        [$me['id'], $name, $mime, $now]
    );
    if (!@touch(storage_path($name))) {
        q('DELETE FROM fk_files WHERE id = ?', [$fileId]);
        fail('storage', 'Der Speicherordner ist nicht beschreibbar. Bitte Rechte von "storage" prüfen.', 500);
    }
    q('INSERT INTO fk_ptt_live (file_id, chat_id, sender_id, created_at) VALUES (?,?,?,?)', [$fileId, $chatId, $me['id'], $now]);
    emit(array_diff(chat_member_ids($chatId), [$me['id']]), 'ptt_start', [
        'chat_id' => $chatId,
        'file_id' => $fileId,
        'user_id' => $me['id'],
        'mime'    => $mime,
        'codec'   => $codec,
        'at'      => $now,
    ]);
    return ['file_id' => $fileId, 'max_seconds' => (int) cfg('ptt_max_seconds')];
}

/** Ein Stück Ton anhängen (roher Body). */
function api_ptt_chunk(): array
{
    $me = require_user();
    $fileId = (int) ($_GET['file_id'] ?? 0);
    $f = row(
        'SELECT f.* FROM fk_ptt_live p JOIN fk_files f ON f.id = p.file_id WHERE p.file_id = ? AND p.sender_id = ?',
        [$fileId, $me['id']]
    );
    if (!$f) {
        fail('ended', 'Der Funkspruch ist bereits beendet.', 410);
    }
    // großzügige Obergrenze: 64 kbit/s über die maximale Dauer
    $max = (int) cfg('ptt_max_seconds') * 8000 + 200000;
    $path = storage_path($f['storage_name']);
    $data = (string) file_get_contents('php://input', false, null, 0, $max + 1);
    clearstatcache(true, $path);
    $size = is_file($path) ? (int) filesize($path) : 0;
    // "offset" = wie viel die App schon gesendet glaubt. Passt das nicht, kam ein
    // Stück doppelt an (Antwort ging verloren) -> nicht noch einmal anhängen.
    if (isset($_GET['offset']) && (int) $_GET['offset'] !== $size) {
        return ['size' => $size, 'duplicate' => true];
    }
    if ($size + strlen($data) > $max) {
        fail('too_large', 'Der Funkspruch ist zu lang.', 413);
    }
    if (file_put_contents($path, $data, FILE_APPEND | LOCK_EX) === false) {
        fail('storage', 'Der Speicherordner ist nicht beschreibbar.', 500);
    }
    return ['size' => $size + strlen($data)];
}

/** Funkspruch beenden (Taste losgelassen) oder verwerfen (cancel). */
function api_ptt_end(): array
{
    $me = require_user();
    $in = input();
    $fileId = int_in($in, 'file_id');
    if (!val('SELECT 1 FROM fk_ptt_live WHERE file_id = ? AND sender_id = ?', [$fileId, $me['id']])) {
        return ['message' => null];
    }
    $waveform = null;
    if (isset($in['waveform']) && is_array($in['waveform'])) {
        $waveform = array_map(function ($v) {
            return max(0, min(100, (int) $v));
        }, array_slice(array_values($in['waveform']), 0, 64));
    }
    return ['message' => ptt_finalize($fileId, max(0, int_in($in, 'duration')), $waveform, bool_in($in, 'cancel'))];
}

/**
 * Live-Abruf für Zuhörer:  api/?a=ptt.stream&file_id=..&offset=..
 *
 * Wartet kurz, bis hinter "offset" neue Tondaten liegen, und liefert sie.
 * Antwort-Header  X-Ptt-Ended: 1  sobald der Funkspruch zu Ende ist und alle
 * Daten abgeholt wurden.
 */
function api_ptt_stream(): void
{
    $me = require_user();
    $fileId = (int) ($_GET['file_id'] ?? 0);
    $offset = max(0, (int) ($_GET['offset'] ?? 0));
    @set_time_limit(40);

    $ended = function () {
        header('Content-Type: application/octet-stream');
        header('Cache-Control: no-store');
        header('X-Ptt-Ended: 1');
        header('Content-Length: 0');
        exit;
    };

    $f = row('SELECT * FROM fk_files WHERE id = ?', [$fileId]);
    if (!$f) {
        $ended();   // verworfen (zu kurz oder abgebrochen)
    }
    $live = row('SELECT * FROM fk_ptt_live WHERE file_id = ?', [$fileId]);
    if ($live) {
        if (!member_of((int) $live['chat_id'], $me['id'])) {
            http_response_code(404);
            exit;
        }
    } elseif (!can_access_file($f, $me['id'])) {
        http_response_code(404);
        exit;
    }

    $path = storage_path($f['storage_name']);
    $deadline = microtime(true) + 8;
    $isLive = (bool) $live;
    $lastCheck = microtime(true);
    while (true) {
        clearstatcache(true, $path);
        $size = is_file($path) ? (int) filesize($path) : 0;
        if ($size > $offset || !$isLive || microtime(true) >= $deadline) {
            break;
        }
        usleep(40000);
        if (microtime(true) - $lastCheck >= 0.35) {
            $lastCheck = microtime(true);
            if (!val('SELECT 1 FROM fk_ptt_live WHERE file_id = ?', [$fileId])) {
                $isLive = false;
            } elseif (active_ptt((int) $live['chat_id']) === null) {
                $isLive = false;    // abgerissen und soeben aufgeräumt
            }
        }
    }
    clearstatcache(true, $path);
    if (!is_file($path)) {
        $ended();
    }
    $size = (int) filesize($path);
    $len = max(0, $size - $offset);

    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    header('Content-Type: application/octet-stream');
    header('Cache-Control: no-store');
    header('X-Ptt-Ended: ' . ((!$isLive && $len === 0) ? '1' : '0'));
    header('Content-Length: ' . $len);
    if ($len > 0) {
        $fp = fopen($path, 'rb');
        fseek($fp, $offset);
        echo fread($fp, $len);
        fclose($fp);
    }
    exit;
}
