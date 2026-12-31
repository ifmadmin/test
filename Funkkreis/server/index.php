<?php
/**
 * Funkkreis – Startseite der App.
 *
 * Die Seite enthält nur das Grundgerüst. Alles Weitere erledigt JavaScript
 * (jQuery) in assets/js/ über die API in api/.
 */

$cfgFile = __DIR__ . '/api/config.php';
$cfg = is_file($cfgFile) ? (array) require $cfgFile : [];
$appName = htmlspecialchars((string) ($cfg['app_name'] ?? 'Funkkreis'), ENT_QUOTES, 'UTF-8');

$versionFile = __DIR__ . '/api/version.php';
$version = is_file($versionFile) ? (string) require $versionFile : '';

// Die App hängt "?fresh=…" an, wenn sie einen unvollständigen Stand bemerkt hat und
// alle Dateien garantiert frisch (am Zwischenspeicher vorbei) laden möchte.
$fresh = preg_replace('/\D/', '', (string) ($_GET['fresh'] ?? ''));

/**
 * Hängt Änderungsdatum UND Größe an die Adresse einer Datei an. Dadurch lädt der
 * Browser nach einem Update frische Dateien – und eine Datei, die während des
 * Hochladens erst halb geschrieben war, bekommt später eine andere Adresse.
 */
function asset(string $path): string
{
    global $fresh;
    $file = __DIR__ . '/' . $path;
    clearstatcache(true, $file);
    $key = ((int) @filemtime($file)) . '-' . ((int) @filesize($file));
    return $path . '?v=' . $key . ($fresh !== '' ? '&r=' . substr($fresh, 0, 15) : '');
}

header('Content-Type: text/html; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Permissions-Policy: microphone=(self), camera=(self), geolocation=(self)');
header("Content-Security-Policy: default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; "
    . "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; "
    . "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
header('Cache-Control: no-cache');
?>
<!DOCTYPE html>
<html lang="de" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="theme-color" content="#f3f2f8">
<meta name="color-scheme" content="light dark">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="<?= $appName ?>">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="robots" content="noindex, nofollow">
<title><?= $appName ?></title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/svg+xml" href="assets/img/icon.svg">
<link rel="apple-touch-icon" href="assets/img/icon-192.png">
<link rel="preload" href="assets/fonts/figtree-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="<?= asset('assets/css/app.css') ?>">
</head>
<body data-app-name="<?= $appName ?>" data-configured="<?= $cfg ? '1' : '0' ?>" data-version="<?= htmlspecialchars($version, ENT_QUOTES, 'UTF-8') ?>">
<?php readfile(__DIR__ . '/assets/img/icons.svg'); ?>

<!-- Ladebildschirm -->
<div id="boot" class="boot">
  <div class="boot-logo"><img src="assets/img/icon.svg" alt="" width="84" height="84"></div>
  <div class="boot-name"><?= $appName ?></div>
  <div class="boot-spinner"></div>
  <div class="boot-msg" id="bootMsg"></div>
</div>

<!-- Anmeldung / Registrierung -->
<div id="auth" class="auth" hidden>
  <div class="auth-card">
    <div class="auth-brand">
      <img src="assets/img/icon.svg" alt="" width="64" height="64">
      <h1><?= $appName ?></h1>
      <p id="authTagline">Dein Kreis. Dein Server. Direkt verbunden.</p>
    </div>
    <div class="seg" id="authTabs">
      <button type="button" class="is-active" data-mode="login">Anmelden</button>
      <button type="button" data-mode="register">Registrieren</button>
    </div>
    <form id="authForm" autocomplete="on" novalidate>
      <label class="field" data-for="register">
        <span>Anzeigename</span>
        <input type="text" name="name" maxlength="64" autocomplete="name" placeholder="z. B. Anna Berger">
      </label>
      <label class="field">
        <span>Benutzername</span>
        <input type="text" name="username" maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="z. B. anna">
      </label>
      <label class="field">
        <span>Passwort</span>
        <input type="password" name="password" maxlength="200" autocomplete="current-password" placeholder="mindestens 8 Zeichen">
      </label>
      <label class="field" data-for="register" id="inviteField">
        <span>Einladungscode</span>
        <input type="text" name="invite" maxlength="64" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="vom Administrator">
      </label>
      <div class="form-error" id="authError" hidden></div>
      <button type="submit" class="btn btn-primary btn-block" id="authSubmit">Anmelden</button>
    </form>
    <p class="auth-hint" id="authHint"></p>
  </div>
</div>

<!-- Die eigentliche App -->
<div id="shell" class="shell" hidden>

  <!-- Linke Spalte: Listen + Navigation -->
  <aside class="side" id="side">
    <div class="views">

      <!-- Chats -->
      <section class="view is-active" data-view="chats">
        <header class="view-head">
          <h2>Chats</h2>
          <div class="head-actions">
            <button class="icon-btn" id="btnStarred" title="Markierte Nachrichten"><svg class="ic"><use href="#i-star"/></svg></button>
            <button class="icon-btn" id="btnNewChat" title="Neuer Chat"><svg class="ic"><use href="#i-plus"/></svg></button>
          </div>
        </header>
        <div class="search">
          <svg class="ic"><use href="#i-search"/></svg>
          <input type="search" id="chatSearch" placeholder="Suchen" autocomplete="off" enterkeyhint="search">
        </div>
        <div class="chips" id="chatFilter">
          <button class="chip is-active" data-filter="all">Alle</button>
          <button class="chip" data-filter="unread">Ungelesen</button>
          <button class="chip" data-filter="groups">Gruppen</button>
          <button class="chip" data-filter="archived">Archiv</button>
        </div>
        <div class="list scroll" id="chatList"></div>
      </section>

      <!-- Funk (Walkie-Talkie) -->
      <section class="view view-funk" data-view="funk">
        <header class="view-head">
          <h2>Funk</h2>
          <div class="head-actions">
            <button class="icon-btn" id="funkListen" title="Mithören an/aus"><svg class="ic"><use href="#i-volume-2"/></svg></button>
          </div>
        </header>
        <div class="funk scroll">
          <button class="funk-channel" id="funkChannel">
            <span class="funk-channel-av" id="funkChannelAv"></span>
            <span class="funk-channel-text">
              <small>Kanal</small>
              <b id="funkChannelName">Kanal wählen</b>
            </span>
            <svg class="ic"><use href="#i-chevron-down"/></svg>
          </button>

          <div class="funk-stage" id="funkStage" data-state="idle">
            <div class="funk-rings"><i></i><i></i><i></i></div>
            <button class="funk-btn" id="funkBtn" aria-label="Halten zum Sprechen">
              <span class="funk-btn-icon"><svg class="ic"><use href="#i-mic"/></svg></span>
              <span class="funk-btn-av" id="funkSpeakerAv"></span>
            </button>
          </div>
          <div class="funk-status">
            <b id="funkStatus">Halten zum Sprechen</b>
            <span id="funkSub">Loslassen beendet den Funkspruch</span>
          </div>
          <div class="funk-meter" id="funkMeter"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>

          <div class="funk-log">
            <h3>Letzte Funksprüche</h3>
            <div id="funkLog"></div>
          </div>
        </div>
      </section>

      <!-- Kontakte -->
      <section class="view" data-view="people">
        <header class="view-head">
          <h2>Kontakte</h2>
          <div class="head-actions">
            <button class="icon-btn" id="btnNewGroup" title="Neue Gruppe"><svg class="ic"><use href="#i-users-round"/></svg></button>
          </div>
        </header>
        <div class="search">
          <svg class="ic"><use href="#i-search"/></svg>
          <input type="search" id="peopleSearch" placeholder="Kontakte suchen" autocomplete="off">
        </div>
        <div class="list scroll" id="peopleList"></div>
      </section>

      <!-- Einstellungen -->
      <section class="view" data-view="settings">
        <header class="view-head"><h2>Einstellungen</h2></header>
        <div class="scroll settings" id="settingsBody"></div>
      </section>
    </div>

    <nav class="tabbar" id="tabbar">
      <button class="tab is-active" data-tab="chats"><span class="tab-ic"><svg class="ic"><use href="#i-message-circle"/></svg><i class="tab-badge" id="tabBadge" hidden></i></span><span>Chats</span></button>
      <button class="tab" data-tab="funk"><span class="tab-ic"><svg class="ic"><use href="#i-radio"/></svg><i class="tab-live" id="tabLive" hidden></i></span><span>Funk</span></button>
      <button class="tab" data-tab="people"><span class="tab-ic"><svg class="ic"><use href="#i-users"/></svg></span><span>Kontakte</span></button>
      <button class="tab" data-tab="settings"><span class="tab-ic"><svg class="ic"><use href="#i-settings"/></svg></span><span>Einstellungen</span></button>
    </nav>
  </aside>

  <!-- Rechte Spalte: der geöffnete Chat -->
  <main class="main" id="main">
    <div class="main-empty" id="mainEmpty">
      <img src="assets/img/icon.svg" alt="" width="88" height="88">
      <h2><?= $appName ?></h2>
      <p>Wähle links einen Chat aus oder starte einen neuen.</p>
    </div>

    <section class="chat" id="chat" hidden>
      <header class="chat-head">
        <button class="icon-btn chat-back" id="chatBack" title="Zurück"><svg class="ic"><use href="#i-arrow-left"/></svg></button>
        <button class="chat-peer" id="chatPeer">
          <span id="chatAvatar"></span>
          <span class="chat-peer-text">
            <b id="chatTitle"></b>
            <small id="chatSub"></small>
          </span>
        </button>
        <div class="head-actions">
          <button class="icon-btn" id="chatCallVideo" title="Videoanruf"><svg class="ic"><use href="#i-video"/></svg></button>
          <button class="icon-btn" id="chatCallAudio" title="Anruf"><svg class="ic"><use href="#i-phone"/></svg></button>
          <button class="icon-btn" id="chatMenu" title="Mehr"><svg class="ic"><use href="#i-ellipsis-vertical"/></svg></button>
        </div>
      </header>

      <div class="chat-search" id="chatSearchBar" hidden>
        <svg class="ic"><use href="#i-search"/></svg>
        <input type="search" id="chatSearchInput" placeholder="In diesem Chat suchen" autocomplete="off" enterkeyhint="search">
        <button class="icon-btn" id="chatSearchClose"><svg class="ic"><use href="#i-x"/></svg></button>
      </div>
      <div class="chat-search-results scroll" id="chatSearchResults" hidden></div>

      <div class="chat-live" id="chatLive" hidden></div>
      <div class="chat-call" id="chatCall" hidden></div>

      <div class="chat-body">
        <div class="messages scroll" id="messages">
          <div class="msg-loader" id="msgLoader" hidden><span class="spinner"></span></div>
          <div id="msgList"></div>
        </div>
        <button class="to-bottom" id="toBottom" hidden><svg class="ic"><use href="#i-chevron-down"/></svg><i id="toBottomBadge" hidden></i></button>
      </div>

      <footer class="composer" id="composer">
        <div class="composer-context" id="composerContext" hidden></div>
        <div class="composer-row" id="composerRow">
          <button class="icon-btn" id="btnAttach" title="Anhängen"><svg class="ic"><use href="#i-plus"/></svg></button>
          <div class="composer-input">
            <textarea id="msgInput" rows="1" placeholder="Nachricht" maxlength="8000" enterkeyhint="enter"></textarea>
            <button class="icon-btn" id="btnEmoji" title="Emojis"><svg class="ic"><use href="#i-smile"/></svg></button>
          </div>
          <button class="icon-btn btn-funk" id="btnPtt" title="Gedrückt halten zum Funken"><svg class="ic"><use href="#i-radio"/></svg></button>
          <button class="round-btn" id="btnSend" data-mode="mic" title="Sprachnachricht">
            <svg class="ic ic-mic"><use href="#i-mic"/></svg>
            <svg class="ic ic-send"><use href="#i-send"/></svg>
          </button>
        </div>
        <div class="recorder" id="recorder" hidden>
          <button class="icon-btn danger" id="recCancel" title="Verwerfen"><svg class="ic"><use href="#i-trash-2"/></svg></button>
          <div class="rec-live"><i class="rec-dot"></i><b id="recTime">0:00</b><div class="rec-bars" id="recBars"></div></div>
          <button class="round-btn" id="recSend" title="Senden"><svg class="ic"><use href="#i-send"/></svg></button>
        </div>
        <div class="emoji-panel" id="emojiPanel" hidden></div>
      </footer>
    </section>
  </main>
</div>

<!-- Schwebende Ebenen: Dialoge, Bildbetrachter, Anrufe, Hinweise -->
<div id="liveBanner" class="live-banner" hidden></div>
<div id="layers"></div>
<div id="toasts" class="toasts"></div>
<div id="offlineBar" class="offline-bar" hidden><svg class="ic"><use href="#i-wifi-off"/></svg> Keine Verbindung – es wird neu verbunden …</div>

<input type="file" id="fileMedia" accept="image/*,video/*" multiple hidden>
<input type="file" id="fileCamera" accept="image/*" capture="environment" hidden>
<input type="file" id="fileAny" multiple hidden>
<input type="file" id="fileAvatar" accept="image/*" hidden>

<script src="<?= asset('assets/vendor/jquery.min.js') ?>"></script>
<script src="<?= asset('assets/js/core.js') ?>"></script>
<script src="<?= asset('assets/js/ui.js') ?>"></script>
<script src="<?= asset('assets/js/sound.js') ?>"></script>
<script src="<?= asset('assets/js/media.js') ?>"></script>
<script src="<?= asset('assets/js/emoji.js') ?>"></script>
<script src="<?= asset('assets/js/chatlist.js') ?>"></script>
<script src="<?= asset('assets/js/chatview.js') ?>"></script>
<script src="<?= asset('assets/js/funk.js') ?>"></script>
<script src="<?= asset('assets/js/call.js') ?>"></script>
<script src="<?= asset('assets/js/gcall.js') ?>"></script>
<script src="<?= asset('assets/js/settings.js') ?>"></script>
<script src="<?= asset('assets/js/push.js') ?>"></script>
<script src="<?= asset('assets/js/update.js') ?>"></script>
<script src="<?= asset('assets/js/realtime.js') ?>"></script>
<script src="<?= asset('assets/js/app.js') ?>"></script>
</body>
</html>
