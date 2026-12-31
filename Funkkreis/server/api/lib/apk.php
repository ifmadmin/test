<?php
/**
 * Funkkreis – Aktualisierung der Android-App.
 *
 * Liegt im Hauptordner der Installation eine Datei "funkkreis.apk", liest der
 * Server daraus Versionsnummer und Paketnamen. Die App vergleicht das mit der
 * installierten Version und bietet bei Bedarf "Aktualisieren" an.
 *
 * Eine APK ist ein ZIP-Archiv; die Version steht in der darin enthaltenen
 * Datei AndroidManifest.xml (in einem binären XML-Format). Beides wird hier
 * ohne zusätzliche PHP-Erweiterungen gelesen (nur zlib für gzinflate).
 */

/** Pfad der abgelegten APK (Groß-/Kleinschreibung egal) oder null. */
function apk_file(): ?string
{
    $root = dirname(__DIR__, 2);
    $want = strtolower((string) cfg('apk_file', 'funkkreis.apk'));
    foreach ((array) @scandir($root) as $name) {
        if (strtolower((string) $name) === $want && is_file($root . '/' . $name)) {
            return $root . '/' . $name;
        }
    }
    return null;
}

/**
 * Angaben zur abgelegten APK:  ['code' => 3, 'name' => '1.0.2', 'url' => 'funkkreis.apk',
 * 'size' => …, 'sha256' => …]  oder null, wenn keine (lesbare) APK vorhanden ist.
 * Das Ergebnis wird gemerkt, bis sich die Datei ändert.
 */
function apk_info(): ?array
{
    $path = apk_file();
    if ($path === null) {
        return null;
    }
    clearstatcache(true, $path);
    $stamp = filemtime($path) . ':' . filesize($path) . ':' . basename($path);
    $cached = json_decode((string) setting('apk_info', ''), true);
    if (is_array($cached) && ($cached['stamp'] ?? '') === $stamp) {
        return $cached['info'];
    }
    $info = null;
    try {
        $manifest = zip_read_entry($path, 'AndroidManifest.xml');
        $m = $manifest !== null ? axml_manifest_info($manifest) : null;
        if ($m && $m['package'] === 'de.funkkreis.app' && $m['code'] > 0) {
            $info = [
                'code'   => $m['code'],
                'name'   => $m['name'],
                'url'    => basename($path),
                'size'   => (int) filesize($path),
                'sha256' => hash_file('sha256', $path),
            ];
        }
    } catch (Throwable $e) {
        error_log('Funkkreis APK: ' . $e->getMessage());
    }
    set_setting('apk_info', json_encode(['stamp' => $stamp, 'info' => $info]));
    return $info;
}

/** Liest eine einzelne Datei aus einem ZIP-Archiv (ohne ZipArchive-Erweiterung). */
function zip_read_entry(string $zipPath, string $entry): ?string
{
    $fp = @fopen($zipPath, 'rb');
    if (!$fp) {
        return null;
    }
    try {
        $size = filesize($zipPath);
        // Das Inhaltsverzeichnis steht am Ende; dessen Lage nennt der Abschlussblock
        $tailLen = (int) min($size, 66000);
        fseek($fp, $size - $tailLen);
        $tail = fread($fp, $tailLen);
        $pos = strrpos($tail, "PK\x05\x06");
        if ($pos === false) {
            return null;
        }
        $eocd = unpack('vdisk/vcdDisk/vcountDisk/vcount/Vsize/Voffset', substr($tail, $pos + 4, 16));
        fseek($fp, $eocd['offset']);
        $dir = fread($fp, $eocd['size']);
        $p = 0;
        for ($i = 0; $i < $eocd['count'] && $p + 46 <= strlen($dir); $i++) {
            if (substr($dir, $p, 4) !== "PK\x01\x02") {
                return null;
            }
            $h = unpack('vmethod', substr($dir, $p + 10, 2)) + unpack('Vcsize/Vusize', substr($dir, $p + 20, 8))
               + unpack('vnlen/velen/vclen', substr($dir, $p + 28, 6)) + unpack('Vlocal', substr($dir, $p + 42, 4));
            $name = substr($dir, $p + 46, $h['nlen']);
            if ($name === $entry) {
                if ($h['usize'] > 5 * 1024 * 1024) {
                    return null;
                }
                fseek($fp, $h['local']);
                $lh = fread($fp, 30);
                if (substr($lh, 0, 4) !== "PK\x03\x04") {
                    return null;
                }
                $l = unpack('vnlen/velen', substr($lh, 26, 4));
                fseek($fp, $h['local'] + 30 + $l['nlen'] + $l['elen']);
                $data = $h['csize'] > 0 ? fread($fp, $h['csize']) : '';
                if ($h['method'] === 0) {
                    return $data;
                }
                $out = $h['method'] === 8 ? @gzinflate($data) : false;
                return $out === false ? null : $out;
            }
            $p += 46 + $h['nlen'] + $h['elen'] + $h['clen'];
        }
        return null;
    } finally {
        fclose($fp);
    }
}

/**
 * Liest Paketname, versionCode und versionName aus einem binären AndroidManifest.xml.
 * Aufbau der Datei: Kopf, Zeichenketten-Tabelle, Tabelle der Attribut-Kennungen,
 * danach die XML-Elemente; gebraucht wird nur das erste Element (<manifest>).
 */
function axml_manifest_info(string $x): ?array
{
    if (strlen($x) < 16 || unpack('v', $x)[1] !== 0x0003) {
        return null;
    }
    $strings = null;      // [Anfang der Tabelle, Anzahl, UTF-8?, Anfang der Zeichenketten]
    $resIds = [];
    $pos = 8;
    $len = strlen($x);
    while ($pos + 8 <= $len) {
        $c = unpack('vtype/vhead/Vsize', substr($x, $pos, 8));
        if ($c['size'] < 8) {
            return null;
        }
        if ($c['type'] === 0x0001) {                 // Zeichenketten-Tabelle
            $s = unpack('Vcount/Vstyles/Vflags/Vstart', substr($x, $pos + 8, 16));
            $strings = ['pos' => $pos, 'head' => $c['head'], 'count' => $s['count'], 'utf8' => (bool) ($s['flags'] & 0x100), 'start' => $pos + $s['start']];
        } elseif ($c['type'] === 0x0180) {           // Kennungen der Attribute (z. B. versionCode)
            $resIds = array_values(unpack('V*', substr($x, $pos + $c['head'], $c['size'] - $c['head'])));
        } elseif ($c['type'] === 0x0102) {           // erstes Element: <manifest …>
            if ($strings === null) {
                return null;
            }
            $str = function (int $i) use ($x, $strings): string {
                if ($i < 0 || $i >= $strings['count']) {
                    return '';
                }
                $off = $strings['start'] + unpack('V', substr($x, $strings['pos'] + $strings['head'] + 4 * $i, 4))[1];
                if ($strings['utf8']) {
                    // Länge in Zeichen, dann Länge in Bytes (je 1 oder 2 Bytes), dann der Text
                    $off += (ord($x[$off]) & 0x80) ? 2 : 1;
                    $n = ord($x[$off]);
                    if ($n & 0x80) {
                        $n = (($n & 0x7F) << 8) | ord($x[$off + 1]);
                        $off += 2;
                    } else {
                        $off += 1;
                    }
                    return substr($x, $off, $n);
                }
                $n = unpack('v', substr($x, $off, 2))[1];
                $off += 2;
                if ($n & 0x8000) {
                    $n = (($n & 0x7FFF) << 16) | unpack('v', substr($x, $off, 2))[1];
                    $off += 2;
                }
                return (string) mb_convert_encoding(substr($x, $off, $n * 2), 'UTF-8', 'UTF-16LE');
            };
            $e = unpack('vattrStart/vattrSize/vattrCount', substr($x, $pos + $c['head'] + 8, 6));
            $out = ['package' => '', 'code' => 0, 'name' => ''];
            $a = $pos + $c['head'] + $e['attrStart'];
            for ($i = 0; $i < $e['attrCount']; $i++, $a += $e['attrSize']) {
                $at = unpack('Vns/Vname/Vraw/vsize/Cres0/Ctype/Vdata', substr($x, $a, 20));
                $resId = $resIds[$at['name']] ?? 0;
                $value = $at['type'] === 0x03 ? $str($at['data']) : (string) $at['data'];
                if ($resId === 0x0101021b) {
                    $out['code'] = (int) $at['data'];
                } elseif ($resId === 0x0101021c) {
                    $out['name'] = $value;
                } elseif ($resId === 0 && $str($at['name']) === 'package') {
                    $out['package'] = $value;
                }
            }
            return $out;
        }
        $pos += $c['size'];
    }
    return null;
}
