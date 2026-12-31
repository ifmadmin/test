<?php
/**
 * Funkkreis – Dateien: Hochladen in Stücken, Vorschaubilder, Ausliefern.
 *
 * Ablauf beim Hochladen:
 *   1. files.init    -> legt die Datei an, liefert die ID
 *   2. files.chunk   -> hängt ein Stück an (roher Body, beliebig oft)
 *   3. files.thumb   -> optional: Vorschaubild (JPEG, vom Gerät erzeugt)
 *   4. files.finish  -> prüft Größe und Dateityp, gibt die Datei frei
 *
 * Dateien liegen unter zufälligen Namen ohne Endung im Speicherordner und
 * werden nur über files.get nach Rechteprüfung ausgeliefert.
 */

const FK_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const FK_VIDEO_MIMES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp', 'video/x-m4v', 'video/x-matroska'];
const FK_AUDIO_MIMES = [
    'audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/ogg', 'audio/webm', 'audio/wav',
    'audio/x-wav', 'audio/flac', 'audio/x-flac', 'audio/opus', 'audio/amr', 'audio/3gpp',
];

function detect_mime(string $path): string
{
    $fi = new finfo(FILEINFO_MIME_TYPE);
    $m = $fi->file($path);
    return is_string($m) && $m !== '' ? $m : 'application/octet-stream';
}

/** Ordnet einen erkannten Dateityp einer Art zu: [kind, mime]. */
function classify_file(string $mime, string $hint): array
{
    if (in_array($mime, FK_IMAGE_MIMES, true)) {
        return ['image', $mime];
    }
    // Sprachaufnahmen stecken in Video-Containern (webm/mp4/ogg) ohne Bildspur
    if ($hint === 'audio') {
        $map = ['video/webm' => 'audio/webm', 'video/mp4' => 'audio/mp4', 'application/ogg' => 'audio/ogg', 'video/ogg' => 'audio/ogg', 'video/3gpp' => 'audio/3gpp'];
        if (isset($map[$mime])) {
            return ['audio', $map[$mime]];
        }
    }
    if (in_array($mime, FK_AUDIO_MIMES, true)) {
        return ['audio', $mime];
    }
    if (in_array($mime, FK_VIDEO_MIMES, true)) {
        return ['video', $mime];
    }
    if ($mime === 'application/ogg') {
        return ['audio', 'audio/ogg'];
    }
    return ['file', $mime];
}

/** Erkennt die gängigen Behälter für Tonaufnahmen an den ersten Bytes der Datei. */
function sniff_audio_container(string $path): ?string
{
    $head = (string) @file_get_contents($path, false, null, 0, 12);
    if (substr($head, 4, 4) === 'ftyp') {
        return 'audio/mp4';
    }
    if (substr($head, 0, 4) === "\x1A\x45\xDF\xA3") {
        return 'audio/webm';
    }
    if (substr($head, 0, 4) === 'OggS') {
        return 'audio/ogg';
    }
    return null;
}

function upload_row(int $id, int $userId): array
{
    $f = row("SELECT * FROM fk_files WHERE id = ? AND uploader_id = ? AND status = 'uploading'", [$id, $userId]);
    if (!$f) {
        fail('file', 'Upload nicht gefunden.', 404);
    }
    return $f;
}

function api_files_init(): array
{
    $me = require_user();
    $in = input();
    $size = int_in($in, 'size');
    $max = (int) cfg('max_upload_mb') * 1024 * 1024;
    if ($size <= 0) {
        fail('size', 'Die Datei ist leer.');
    }
    if ($size > $max) {
        fail('too_large', 'Die Datei ist zu groß (maximal ' . (int) cfg('max_upload_mb') . ' MB).', 413);
    }
    $purpose = str_in($in, 'purpose', 12) === 'avatar' ? 'avatar' : 'message';
    $name = str_in($in, 'name', 255);
    $name = trim(str_replace(['/', '\\', "\0"], '_', $name));
    if ($name === '') {
        $name = 'Datei';
    }
    $id = insert(
        'INSERT INTO fk_files (uploader_id, purpose, storage_name, original_name, size, created_at) VALUES (?,?,?,?,?,?)',
        [$me['id'], $purpose, bin2hex(random_bytes(20)), $name, $size, now_ms()]
    );
    return ['id' => $id];
}

/** Hängt den rohen Body an eine Datei an und gibt die neue Größe zurück. */
function append_body(string $path, int $maxTotal): int
{
    $in = fopen('php://input', 'rb');
    $out = fopen($path, 'ab');
    if (!$in || !$out) {
        fail('storage', 'Der Speicherordner ist nicht beschreibbar. Bitte Rechte von "storage" prüfen.', 500);
    }
    flock($out, LOCK_EX);
    clearstatcache(true, $path);
    $size = (int) filesize($path);
    while (!feof($in)) {
        $buf = fread($in, 65536);
        if ($buf === false || $buf === '') {
            break;
        }
        $size += strlen($buf);
        if ($size > $maxTotal) {
            flock($out, LOCK_UN);
            fclose($out);
            fail('too_large', 'Es wurden mehr Daten gesendet als angekündigt.', 413);
        }
        fwrite($out, $buf);
    }
    fflush($out);
    flock($out, LOCK_UN);
    fclose($out);
    fclose($in);
    return $size;
}

/** Ein Stück anhängen. "offset" muss der bisherigen Größe entsprechen (sonst wird diese gemeldet). */
function api_files_chunk(): array
{
    $me = require_user();
    $f = upload_row((int) ($_GET['id'] ?? 0), $me['id']);
    $path = storage_path($f['storage_name']);
    clearstatcache(true, $path);
    $have = is_file($path) ? (int) filesize($path) : 0;
    $offset = (int) ($_GET['offset'] ?? 0);
    if ($offset !== $have) {
        // Stück doppelt oder in falscher Reihenfolge -> App setzt an der richtigen Stelle fort
        return ['size' => $have, 'resync' => true];
    }
    return ['size' => append_body($path, (int) $f['size'])];
}

/** Vorschaubild speichern (kleines JPEG/WebP, höchstens 400 KB). */
function api_files_thumb(): array
{
    $me = require_user();
    $f = upload_row((int) ($_GET['id'] ?? 0), $me['id']);
    $path = storage_path($f['storage_name'], true);
    @unlink($path);
    append_body($path, 400 * 1024);
    if (!in_array(detect_mime($path), ['image/jpeg', 'image/webp', 'image/png'], true)) {
        @unlink($path);
        fail('thumb', 'Ungültiges Vorschaubild.');
    }
    q('UPDATE fk_files SET has_thumb = 1 WHERE id = ?', [$f['id']]);
    return ['ok' => true];
}

/** Upload abschließen. */
function api_files_finish(): array
{
    $me = require_user();
    $in = input();
    $f = upload_row(int_in($in, 'id'), $me['id']);
    $path = storage_path($f['storage_name']);
    clearstatcache(true, $path);
    $size = is_file($path) ? (int) filesize($path) : 0;
    if ($size === 0 || $size !== (int) $f['size']) {
        fail('incomplete', 'Der Upload ist unvollständig.', 409, ['size' => $size]);
    }
    $hint = str_in($in, 'hint', 8);
    $detected = detect_mime($path);
    if ($hint === 'audio' && in_array($detected, ['application/octet-stream', 'text/plain', 'application/x-empty'], true)) {
        // Manche Aufnahmen (z. B. vom iPhone) erkennt der Server nicht am Typ – dann am Dateianfang
        $detected = sniff_audio_container($path) ?? $detected;
    }
    [$kind, $mime] = classify_file($detected, $hint);

    $w = max(0, min(20000, int_in($in, 'w')));
    $h = max(0, min(20000, int_in($in, 'h')));
    if ($kind === 'image') {
        $info = @getimagesize($path);
        if ($info) {
            [$w, $h] = [(int) $info[0], (int) $info[1]];
        }
    }
    if ($f['purpose'] === 'avatar' && $kind !== 'image') {
        file_remove($f);
        fail('avatar', 'Als Profilbild sind nur Bilder erlaubt (JPEG, PNG, GIF, WebP).');
    }
    $duration = max(0, min(24 * 3600 * 1000, int_in($in, 'duration')));
    q(
        "UPDATE fk_files SET status = 'ready', kind = ?, mime = ?, width = ?, height = ?, duration = ? WHERE id = ?",
        [$kind, $mime, $w, $h, $duration, $f['id']]
    );
    return ['file' => file_payload(row('SELECT * FROM fk_files WHERE id = ?', [$f['id']]))];
}

/** Upload abbrechen. */
function api_files_cancel(): array
{
    $me = require_user();
    $f = row("SELECT * FROM fk_files WHERE id = ? AND uploader_id = ?", [int_in(input(), 'id'), $me['id']]);
    if ($f && !val('SELECT COUNT(*) FROM fk_messages WHERE file_id = ?', [$f['id']])
        && !val('SELECT COUNT(*) FROM fk_users WHERE avatar_file_id = ?', [$f['id']])
        && !val('SELECT COUNT(*) FROM fk_chats WHERE avatar_file_id = ?', [$f['id']])) {
        file_remove($f);
    }
    return ['ok' => true];
}

/**
 * Datei ausliefern:  api/?a=files.get&id=12        Original
 *                    api/?a=files.get&id=12&thumb=1  Vorschaubild
 *                    api/?a=files.get&id=12&dl=1     als Download
 */
function api_files_get(): void
{
    $me = require_user();
    $f = row("SELECT * FROM fk_files WHERE id = ? AND status = 'ready'", [(int) ($_GET['id'] ?? 0)]);
    if (!$f || !can_access_file($f, $me['id'])) {
        http_response_code(404);
        exit;
    }
    $thumb = !empty($_GET['thumb']) && $f['has_thumb'];
    $path = storage_path($f['storage_name'], $thumb);
    if (!is_file($path)) {
        http_response_code(404);
        exit;
    }
    if ($thumb) {
        serve_file($path, 'image/jpeg', 'vorschau.jpg', false);
    }
    // Nur harmlose Medientypen direkt anzeigen; alles andere wird als Download ausgeliefert
    $inline = in_array($f['mime'], array_merge(FK_IMAGE_MIMES, FK_VIDEO_MIMES, FK_AUDIO_MIMES, ['application/pdf']), true);
    $download = !empty($_GET['dl']) || !$inline;
    serve_file($path, $inline ? $f['mime'] : 'application/octet-stream', $f['original_name'], $download);
}

/** Schickt eine Datei an den Browser; unterstützt Teilabrufe (Range) fürs Spulen in Videos. */
function serve_file(string $path, string $mime, string $name, bool $download): void
{
    @set_time_limit(0);
    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    @ini_set('zlib.output_compression', '0');
    $size = (int) filesize($path);
    $start = 0;
    $end = $size - 1;

    header('Content-Type: ' . $mime);
    header('X-Content-Type-Options: nosniff');
    header('Accept-Ranges: bytes');
    header('Cache-Control: private, max-age=31536000, immutable');
    header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox");
    $safe = preg_replace('/[^\x20-\x7E]|["\\\\]/', '_', $name);
    header('Content-Disposition: ' . ($download ? 'attachment' : 'inline') . '; filename="' . $safe . '"; filename*=UTF-8\'\'' . rawurlencode($name));

    $range = (string) ($_SERVER['HTTP_RANGE'] ?? '');
    if ($range !== '' && preg_match('/^bytes=(\d*)-(\d*)$/', trim($range), $m) && ($m[1] !== '' || $m[2] !== '')) {
        if ($m[1] === '') {
            $start = max(0, $size - (int) $m[2]);
        } else {
            $start = (int) $m[1];
            if ($m[2] !== '') {
                $end = min($end, (int) $m[2]);
            }
        }
        if ($start > $end || $start >= $size) {
            http_response_code(416);
            header('Content-Range: bytes */' . $size);
            exit;
        }
        http_response_code(206);
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    }
    $left = $end - $start + 1;
    header('Content-Length: ' . $left);
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') {
        exit;
    }
    $fp = fopen($path, 'rb');
    if ($start > 0) {
        fseek($fp, $start);
    }
    while ($left > 0 && !feof($fp)) {
        $buf = fread($fp, (int) min(262144, $left));
        if ($buf === false || $buf === '') {
            break;
        }
        echo $buf;
        $left -= strlen($buf);
        flush();
        if (connection_aborted()) {
            break;
        }
    }
    fclose($fp);
    exit;
}
