/* ==========================================================================
   Funkkreis – Kern: API-Aufrufe, Hilfsfunktionen, Datenhaltung
   Alles hängt am globalen Objekt FK.
   ========================================================================== */
window.FK = {
  VERSION: '1.3.0',       // muss zu api/version.php passen (siehe FK.app.consistent)
  cfg: {},                // Einstellungen vom Server (sys.bootstrap)
  state: {
    me: null,             // eigener Benutzer
    sessionId: 0,
    users: {},            // id -> Benutzer
    chats: {},            // id -> Chat
    online: new Set(),    // IDs der Benutzer, die gerade online sind
    msgs: {},             // chatId -> { list: [], loaded, moreBefore, atLatest }
    activeChat: 0,
    typing: {},           // chatId -> { userId: { kind, until } }
    live: {},             // chatId -> { userId, fileId } laufender Funkspruch
    gcalls: {},           // chatId -> laufender Gruppenanruf
  },
  native: window.FunkkreisNative || null,   // Brücke zur Android-App (falls vorhanden)
};

/* ---------- Einstellungen auf diesem Gerät (localStorage) ----------------- */

FK.prefs = {
  defaults: { theme: 'system', accent: 'violet', sounds: true, pttAuto: true, enterSends: null, wakeLock: true, funkChat: 0, recentEmoji: [] },
  data: {},
  load() {
    try { this.data = JSON.parse(localStorage.getItem('fk_prefs') || '{}') || {}; } catch (e) { this.data = {}; }
  },
  get(key) { return key in this.data ? this.data[key] : this.defaults[key]; },
  set(key, value) {
    this.data[key] = value;
    try { localStorage.setItem('fk_prefs', JSON.stringify(this.data)); } catch (e) { /* Speicher voll/gesperrt */ }
  },
};
FK.prefs.load();

/* ---------- API ------------------------------------------------------------ */

/**
 * Ruft eine API-Aktion auf, z. B. FK.api('messages.send', {...}).
 * Liefert ein Promise mit der Antwort; bei Fehlern { error, message }.
 */
FK.api = function (action, data, opts) {
  return new Promise((resolve, reject) => {
    $.ajax($.extend({
      url: 'api/?a=' + action,
      method: 'POST',
      contentType: 'application/json',
      data: JSON.stringify(data || {}),
      dataType: 'json',
      timeout: 30000,
    }, opts)).done(resolve).fail((xhr) => {
      const r = xhr.responseJSON || { error: 'network', message: 'Keine Verbindung zum Server.' };
      r.status = xhr.status;
      if (xhr.status === 401 && FK.state.me) FK.app.onLoggedOut();
      reject(r);
    });
  });
};

/** Schickt rohe Daten (Datei-Stück) an die API. onProgress(geladen, gesamt) ist optional. */
FK.apiRaw = function (actionWithQuery, blob, onProgress, handle) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', 'api/?a=' + actionWithQuery);
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.timeout = 120000;
    if (onProgress) xhr.upload.onprogress = (e) => onProgress(e.loaded, e.total);
    xhr.onload = () => {
      let r = null;
      try { r = JSON.parse(xhr.responseText); } catch (e) { /* kein JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && r) resolve(r);
      else reject(r || { error: 'network', message: 'Upload fehlgeschlagen.', status: xhr.status });
    };
    xhr.onerror = xhr.ontimeout = () => reject({ error: 'network', message: 'Keine Verbindung zum Server.' });
    xhr.onabort = () => reject({ error: 'aborted', message: 'Abgebrochen.' });
    if (handle) handle.xhr = xhr;
    xhr.send(blob);
  });
};

FK.fileUrl = (id, opts) => 'api/?a=files.get&id=' + id + (opts && opts.thumb ? '&thumb=1' : '') + (opts && opts.dl ? '&dl=1' : '');

/* ---------- Text & HTML ---------------------------------------------------- */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Macht Text sicher für die Ausgabe in HTML. IMMER für Benutzereingaben verwenden. */
FK.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

FK.icon = (name, cls) => '<svg class="ic' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#i-' + name + '"/></svg>';

/** Nachrichtentext: Links anklickbar, *fett*, _kursiv_, ~durchgestrichen~, `Code`. */
FK.richText = function (text) {
  const urlRe = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}])/g;
  return String(text).split(urlRe).map((part, i) => {
    if (i % 2 === 1) {
      const safe = FK.esc(part);
      return '<a href="' + safe + '" target="_blank" rel="noopener noreferrer nofollow">' + safe + '</a>';
    }
    return FK.esc(part)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/(^|[\s(])\*([^\s*][^*\n]*?)\*(?=$|[\s.,;:!?)])/g, '$1<b>$2</b>')
      .replace(/(^|[\s(])_([^\s_][^_\n]*?)_(?=$|[\s.,;:!?)])/g, '$1<i>$2</i>')
      .replace(/(^|[\s(])~([^\s~][^~\n]*?)~(?=$|[\s.,;:!?)])/g, '$1<s>$2</s>');
  }).join('');
};

/** Besteht der Text nur aus 1–3 Emojis? Dann wird er groß dargestellt. */
FK.isJumbo = function (text) {
  const t = String(text).trim();
  if (!t || t.length > 40) return false;
  try {
    if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f|\s)+$/u.test(t) || /^[\d#*\s]+$/.test(t)) return false;
    if (window.Intl && Intl.Segmenter) {
      const n = [...new Intl.Segmenter('de', { granularity: 'grapheme' }).segment(t.replace(/\s/g, ''))].length;
      return n >= 1 && n <= 3;
    }
    return t.length <= 8;
  } catch (e) { return false; }
};

FK.initials = function (name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  const a = parts[0] ? [...parts[0]][0] : '?';
  const b = parts.length > 1 ? [...parts[parts.length - 1]][0] : '';
  return (a + b).toUpperCase();
};

/* ---------- Datum & Zahlen ------------------------------------------------- */

const pad2 = (n) => (n < 10 ? '0' : '') + n;
const DAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

FK.fmtTime = (ts) => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
FK.fmtDate = (ts) => { const d = new Date(ts); return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear(); };
FK.dayKey = (ts) => { const d = new Date(ts); return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); };

/** "Heute", "Gestern", Wochentag oder Datum. */
FK.fmtDay = function (ts) {
  const diff = Math.round((startOfDay(new Date()) - startOfDay(new Date(ts))) / 86400000);
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Gestern';
  if (diff > 1 && diff < 7) return DAYS[new Date(ts).getDay()];
  return FK.fmtDate(ts);
};
/** Kurzform für die Chatliste: Uhrzeit, "Gestern", Wochentag oder Datum. */
FK.fmtListTime = function (ts) {
  if (!ts) return '';
  const diff = Math.round((startOfDay(new Date()) - startOfDay(new Date(ts))) / 86400000);
  if (diff === 0) return FK.fmtTime(ts);
  if (diff === 1) return 'Gestern';
  if (diff < 7) return DAYS[new Date(ts).getDay()].slice(0, 2) + '.';
  return FK.fmtDate(ts).slice(0, 6) + String(new Date(ts).getFullYear()).slice(2);
};
FK.fmtLastSeen = function (ts) {
  if (!ts) return 'noch nie online';
  const day = FK.fmtDay(ts);
  const t = FK.fmtTime(ts);
  if (day === 'Heute') return 'zuletzt online heute um ' + t;
  if (day === 'Gestern') return 'zuletzt online gestern um ' + t;
  return 'zuletzt online ' + (/\d/.test(day) ? 'am ' + day : day + ', ' + t);
};
/** Millisekunden -> "1:07". */
FK.fmtDuration = function (ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (h ? h + ':' + pad2(m) : m) + ':' + pad2(s % 60);
};
FK.fmtSize = function (bytes) {
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (v >= 100 ? Math.round(v) : v.toFixed(1).replace('.', ',')) + ' ' + units[i];
};

FK.uid = function () {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
};
FK.debounce = function (fn, ms) {
  let t;
  return function () { clearTimeout(t); const a = arguments; t = setTimeout(() => fn.apply(this, a), ms); };
};
FK.isTouch = () => window.matchMedia('(pointer: coarse)').matches;
FK.isWide = () => window.matchMedia('(min-width: 900px)').matches;

/* ---------- Benutzer & Chats ---------------------------------------------- */

FK.user = (id) => FK.state.users[id] || { id, name: 'Unbekannt', username: '', about: '', avatar: null, active: false, last_seen: 0 };
FK.firstName = (id) => (id === FK.state.me.id ? 'Du' : FK.user(id).name.split(' ')[0]);

/** Gegenüber in einem Einzelchat (im Chat mit sich selbst: man selbst). */
FK.peer = function (chat) {
  if (!chat || chat.type !== 'direct') return null;
  const other = chat.members.find((m) => m.id !== FK.state.me.id);
  return FK.user(other ? other.id : FK.state.me.id);
};
FK.isSelfChat = (chat) => chat.type === 'direct' && chat.members.length === 1;
FK.chatTitle = function (chat) {
  if (chat.type === 'group') return chat.title || 'Gruppe';
  return FK.isSelfChat(chat) ? 'Notizen (Ich)' : FK.peer(chat).name;
};

/** HTML für ein Profilbild. entity: Benutzer oder Chat. opts: { size, dot } */
FK.avatar = function (entity, opts) {
  opts = opts || {};
  let name, fileId, seed, icon = '';
  if (entity && entity.members) {              // Chat
    if (entity.type === 'group') {
      name = entity.title; fileId = entity.avatar; seed = entity.id + 3;
      if (!fileId) icon = FK.icon('users');
    } else if (FK.isSelfChat(entity)) {
      name = ''; fileId = null; seed = 0; icon = FK.icon('pencil');
    } else {
      const p = FK.peer(entity);
      name = p.name; fileId = p.avatar; seed = p.id;
      if (opts.dot === undefined) opts.dot = FK.state.online.has(p.id);
    }
  } else {
    entity = entity || {};
    name = entity.name; fileId = entity.avatar; seed = entity.id || 0;
  }
  const style = opts.size ? ' style="--s:' + opts.size + 'px"' : '';
  const inner = fileId
    ? '<img src="' + FK.fileUrl(fileId, { thumb: 1 }) + '" alt="" loading="lazy">'
    : (icon || FK.esc(FK.initials(name)));
  return '<span class="av av-c' + (seed % 8) + '"' + style + '>' + inner + (opts.dot ? '<i class="av-dot"></i>' : '') + '</span>';
};

/** Bringt eine Nachricht vom Server in einheitliche Form. */
FK.normMsg = function (m) {
  if (!m.reactions || Array.isArray(m.reactions)) m.reactions = {};
  return m;
};

/** Kurztext einer Nachricht für Chatliste und Benachrichtigungen (ohne HTML). */
FK.previewText = function (m) {
  if (!m) return '';
  switch (m.type) {
    case 'text': return m.body;
    case 'image': return '📷 ' + (m.body || 'Foto');
    case 'video': return '🎬 ' + (m.body || 'Video');
    case 'audio': return m.meta && m.meta.voice ? '🎤 Sprachnachricht' : '🎵 Audio';
    case 'ptt': return '📻 Funkspruch';
    case 'file': return '📎 ' + ((m.file && m.file.name) || 'Datei');
    case 'location': return '📍 Standort';
    case 'call': return FK.callText(m);
    case 'deleted': return '🚫 Nachricht gelöscht';
    case 'system': return FK.systemText(m);
    default: return '';
  }
};

FK.callText = function (m) {
  const meta = m.meta || {};
  const mine = m.sender_id === FK.state.me.id;
  if (meta.group) {
    const gkind = meta.video ? 'Gruppen-Videoanruf' : 'Gruppenanruf';
    if (meta.status === 'missed') return mine ? '📞 ' + gkind + ' – niemand beigetreten' : '📞 Verpasster ' + gkind;
    return '📞 ' + gkind + (meta.count ? ' · ' + meta.count + ' Teilnehmer' : '') + (meta.duration ? ' · ' + FK.fmtDuration(meta.duration) : '');
  }
  const kind = meta.video ? 'Videoanruf' : 'Anruf';
  if (meta.status === 'missed') return mine ? '📞 ' + kind + ' – nicht erreicht' : '📞 Verpasster ' + kind;
  if (meta.status === 'declined') return '📞 ' + kind + ' abgelehnt';
  return '📞 ' + kind + (meta.duration ? ' · ' + FK.fmtDuration(meta.duration) : '');
};

/** Hinweiszeilen in Gruppen ("Anna hat Ben hinzugefügt"). */
FK.systemText = function (m) {
  const meta = m.meta || {};
  const me = FK.state.me.id;
  const actor = m.sender_id === me ? 'Du' : FK.user(m.sender_id).name;
  const hast = m.sender_id === me ? 'hast' : 'hat';
  const names = (meta.users || []).map((id) => (id === me ? 'dich' : FK.user(id).name)).join(', ');
  switch (meta.event) {
    case 'created': return actor + ' ' + hast + ' die Gruppe „' + (meta.title || '') + '“ erstellt';
    case 'renamed': return actor + ' ' + hast + ' die Gruppe in „' + (meta.title || '') + '“ umbenannt';
    case 'avatar': return actor + ' ' + hast + ' das Gruppenbild geändert';
    case 'added': return actor + ' ' + hast + ' ' + names + ' hinzugefügt';
    case 'removed': return actor + ' ' + hast + ' ' + names + ' entfernt';
    case 'left': return actor + ' ' + hast + ' die Gruppe verlassen';
    default: return '';
  }
};

/** Zustellstatus einer eigenen Nachricht: pending | sent | delivered | read */
FK.msgStatus = function (m, chat) {
  if (m.pending) return 'pending';
  if (!chat) return 'sent';
  const others = chat.members.filter((x) => x.id !== FK.state.me.id);
  if (!others.length) return 'read';
  if (others.every((x) => x.read >= m.id)) return 'read';
  if (others.every((x) => x.delivered >= m.id)) return 'delivered';
  return 'sent';
};
FK.ticksHtml = function (status) {
  if (status === 'pending') return '<span class="ticks">' + FK.icon('clock') + '</span>';
  if (status === 'sent') return '<span class="ticks">' + FK.icon('check') + '</span>';
  return '<span class="ticks' + (status === 'read' ? ' is-read' : '') + '">' + FK.icon('check-check') + '</span>';
};

/** Sortierte Chatliste: angeheftete zuerst, dann nach letzter Aktivität. */
FK.sortedChats = function () {
  return Object.values(FK.state.chats).sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const ta = a.last ? a.last.at : a.activity;
    const tb = b.last ? b.last.at : b.activity;
    return tb - ta;
  });
};

FK.totalUnread = () => Object.values(FK.state.chats).reduce((n, c) => n + (c.muted || c.archived ? 0 : c.unread), 0);

/* ---------- Ereignisse innerhalb der App ---------------------------------- */

FK.bus = $({});
FK.on = (name, fn) => FK.bus.on(name, (e, a, b) => fn(a, b));
FK.fire = (name, a, b) => FK.bus.trigger(name, [a, b]);
