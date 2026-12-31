/* ==========================================================================
   Funkkreis – Start der App, Anmeldung, Benachrichtigungen
   ========================================================================== */
FK.app = {
  authMode: 'login',

  /* ---------- Start --------------------------------------------------------- */

  async boot() {
    FK.ui.applyTheme();
    // Über eine Benachrichtigung geöffnet (…/?chat=12): Chat merken, Adresse aufräumen
    const m = /[?&]chat=(\d+)/.exec(location.search);
    if (m) {
      this.pendingChat = +m[1];
      history.replaceState(null, '', location.pathname);
    }
    if (document.body.dataset.configured !== '1') {
      this.bootError('Die Datei api/config.php fehlt. Bitte api/config.sample.php kopieren und die Datenbank eintragen.');
      return;
    }
    try {
      const r = await FK.api('sys.bootstrap', {});
      this.enter(r);
    } catch (e) {
      if (e.status === 401) this.showAuth();
      else this.bootError(e.message || 'Der Server ist nicht erreichbar.', true);
    }
  },

  bootError(msg, retry) {
    $('#boot').addClass('has-error').removeClass('is-done');
    $('#bootMsg').html(FK.esc(msg) + (retry ? '<br><br><button class="btn btn-primary btn-s" id="bootRetry">Erneut versuchen</button>' : ''));
    $('#bootRetry').on('click', () => { $('#boot').removeClass('has-error'); $('#bootMsg').empty(); this.boot(); });
  },

  /** Daten vom Server übernehmen und die App anzeigen. */
  enter(r) {
    const st = FK.state;
    FK.cfg = r.config;
    st.me = r.me;
    st.sessionId = r.session_id;
    st.users = {};
    r.users.forEach((u) => { st.users[u.id] = u; });
    st.chats = {};
    r.chats.forEach((c) => { if (c.last) FK.normMsg(c.last); st.chats[c.id] = c; });
    st.online = new Set(r.online);
    st.msgs = {};
    st.typing = {};
    st.live = {};
    st.gcalls = {};
    (r.gcalls || []).forEach((c) => { st.gcalls[c.chat_id] = c; });

    $('#auth').prop('hidden', true);
    $('#shell').prop('hidden', false);
    $('#boot').addClass('is-done');
    FK.funk.ensureChannel();
    FK.list.render();
    FK.list.showTab(FK.list.tab || 'chats');
    FK.funk.render();
    FK.rt.start(r.cursor);
    if (r.call) FK.call.onInvite(r.call);
    // Gerade erst gestarteter Gruppenanruf, an dem ich noch nicht teilnehme: klingeln
    (r.gcalls || []).forEach((c) => { if (c.caller_id !== st.me.id && !c.participants.includes(st.me.id)) FK.gcall.onInvite(c); });
    this.nativeSync();
    FK.push.init().then(() => FK.push.offer());
    // Aus einer Android-Benachrichtigung heraus geöffnet?
    if (this.pendingChat) { const id = this.pendingChat; this.pendingChat = 0; this.openChat(id); }
  },

  /** Nach längerer Unterbrechung alles frisch vom Server holen. */
  async resync() {
    try {
      const r = await FK.api('sys.bootstrap', {});
      const active = FK.state.activeChat;
      FK.rt.stop();
      const st = FK.state;
      r.users.forEach((u) => { st.users[u.id] = u; });
      st.chats = {};
      r.chats.forEach((c) => { if (c.last) FK.normMsg(c.last); st.chats[c.id] = c; });
      st.online = new Set(r.online);
      st.msgs = {};
      st.live = {};
      st.gcalls = {};
      (r.gcalls || []).forEach((c) => { st.gcalls[c.chat_id] = c; });
      FK.list.render();
      FK.fire('chats');
      FK.rt.start(r.cursor);
      if (active && st.chats[active]) FK.chat.loadLatest().catch(() => {});
    } catch (e) {
      setTimeout(() => FK.rt.loop(), 3000);
    }
  },

  /* ---------- Anmeldung ----------------------------------------------------- */

  async showAuth() {
    $('#shell').prop('hidden', true);
    $('#auth').prop('hidden', false);
    $('#boot').addClass('is-done');
    let first = false;
    try { first = !(await $.getJSON('api/?a=sys.ping')).has_users; } catch (e) { /* Server meldet sich gleich mit Fehler */ }
    this.firstUser = first;
    this.setAuthMode(first ? 'register' : 'login');
  },

  setAuthMode(mode) {
    this.authMode = mode;
    const reg = mode === 'register';
    $('#authTabs button').removeClass('is-active').filter('[data-mode="' + mode + '"]').addClass('is-active');
    $('#authForm [data-for="register"]').prop('hidden', !reg);
    $('#inviteField').prop('hidden', !reg || this.firstUser);
    $('#authSubmit').text(reg ? 'Konto anlegen' : 'Anmelden');
    $('#authForm [name="password"]').attr('autocomplete', reg ? 'new-password' : 'current-password');
    $('#authError').prop('hidden', true);
    $('#authHint').text(this.firstUser && reg ? 'Du bist die erste Person hier und wirst Administrator.' : (reg ? 'Den Einladungscode bekommst du vom Administrator.' : ''));
  },

  deviceName() {
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
    if (FK.native) {
      let model = '';
      try { model = FK.native.deviceName(); } catch (e) { /* ältere App */ }
      return 'Android-App' + (model ? ' · ' + model : '');
    }
    return browser + (os ? ' · ' + os : '');
  },

  async submitAuth() {
    const $f = $('#authForm');
    const data = {
      username: $f.find('[name="username"]').val(),
      password: $f.find('[name="password"]').val(),
      name: $f.find('[name="name"]').val(),
      invite: $f.find('[name="invite"]').val(),
      device: this.deviceName(),
    };
    const $btn = $('#authSubmit').prop('disabled', true);
    $('#authError').prop('hidden', true);
    try {
      await FK.api(this.authMode === 'register' ? 'auth.register' : 'auth.login', data);
      const r = await FK.api('sys.bootstrap', {});
      $f.find('[name="password"]').val('');
      this.enter(r);
      if (this.authMode === 'register' && FK.state.me.admin && r.config.invite_code) {
        setTimeout(() => FK.ui.toast('Willkommen! Den Einladungscode für die anderen findest du unter Einstellungen › Verwaltung.'), 600);
      }
    } catch (e) {
      $('#authError').text(e.message || 'Anmeldung fehlgeschlagen.').prop('hidden', false);
    } finally {
      $btn.prop('disabled', false);
    }
  },

  async logout() {
    FK.rt.stop();
    try { await FK.api('auth.logout', {}); } catch (e) { /* Sitzung ist dann eben schon weg */ }
    this.onLoggedOut();
  },

  /** Sitzung beendet (abgemeldet, gesperrt, Passwort geändert). */
  onLoggedOut() {
    if (!FK.state.me) return;
    FK.rt.stop();
    FK.call.cleanup();
    FK.gcall.stopRing();
    FK.gcall.leaveOnExit();
    FK.gcall.cleanup();
    FK.funk.stopRx();
    FK.state.me = null;
    this.nativeSync();
    location.reload();
  },

  /* ---------- Benutzer & Anwesenheit ---------------------------------------- */

  setOnline(ids) {
    const next = new Set(ids);
    const prev = FK.state.online;
    let changed = next.size !== prev.size;
    if (!changed) for (const id of next) if (!prev.has(id)) { changed = true; break; }
    if (!changed) return;
    // Wer gerade offline ging, war „zuletzt online: jetzt“
    for (const id of prev) if (!next.has(id) && FK.state.users[id]) FK.state.users[id].last_seen = Date.now();
    FK.state.online = next;
    this.refreshPresence();
  },

  onPresence(d) {
    if (FK.state.users[d.user_id]) FK.state.users[d.user_id].last_seen = d.last_seen;
    if (d.online) FK.state.online.add(d.user_id); else FK.state.online.delete(d.user_id);
    this.refreshPresence();
  },

  refreshPresence: FK.debounce(function () {
    FK.list.render();
    if (FK.list.tab === 'people') FK.list.renderPeople();
    if (FK.state.activeChat) FK.chat.renderSub();
    FK.funk.render();
  }, 150),

  onUser(u) {
    FK.state.users[u.id] = u;
    if (FK.state.me && u.id === FK.state.me.id) {
      FK.state.me = u;
      if (FK.list.tab === 'settings') FK.settings.render();
    }
    FK.list.render();
    if (FK.list.tab === 'people') FK.list.renderPeople();
    if (FK.state.activeChat) { FK.chat.renderHead(); }
  },

  /* ---------- Benachrichtigungen -------------------------------------------- */

  /** Neue Nachricht von jemand anderem: Ton, Einblendung, ggf. Browser-Benachrichtigung. */
  notify(m, chat, watching) {
    if (m.type === 'system' || chat.muted) return;
    if (m.type === 'call' && (!m.meta || m.meta.status !== 'missed')) return;
    if (m.type === 'ptt' && m.file && FK.funk.heard.has(m.file.id)) return;      // wurde schon live gehört
    const hidden = document.visibilityState !== 'visible';
    // In der Android-App meldet sich im Hintergrund der eingebaute Dienst
    if (hidden && FK.native) return;
    FK.sound.play('in');
    if (watching) return;
    const title = FK.chatTitle(chat);
    const text = (chat.type === 'group' ? FK.firstName(m.sender_id) + ': ' : '') + FK.previewText(m);
    if (!hidden) {
      // Wer gerade auf die Chatliste schaut, sieht die neue Nachricht dort ohnehin
      const listVisible = FK.list.tab === 'chats' && (FK.isWide() || !FK.state.activeChat);
      if (!listVisible) FK.ui.note({ avatar: FK.avatar(chat, { dot: false }), title, text, onClick: () => FK.chat.open(chat.id) });
    } else if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification(title, { body: text, tag: 'fk-chat-' + chat.id, icon: 'assets/img/icon-192.png' });
        n.onclick = () => { window.focus(); FK.chat.open(chat.id); n.close(); };
      } catch (e) { /* manche Browser erlauben das nur über Service Worker */ }
    }
  },

  /* ---------- Brücke zur Android-App ----------------------------------------- */

  /** Sagt der Android-App, ob jemand angemeldet ist (startet/stoppt den Hintergrunddienst). */
  nativeSync() {
    if (!FK.native || !FK.native.sessionChanged) return;
    try { FK.native.sessionChanged(!!FK.state.me, FK.state.me ? FK.state.me.id : 0); } catch (e) { /* ältere App */ }
  },

  /** Wird von der Android-App aufgerufen, wenn eine Benachrichtigung angetippt wurde. */
  openChat(chatId) {
    chatId = +chatId;
    if (!FK.state.me) { this.pendingChat = chatId; return; }
    const go = () => { if (FK.state.chats[chatId]) { FK.list.showTab('chats'); FK.chat.open(chatId); } };
    if (FK.state.chats[chatId]) go();
    else FK.api('chats.get', { chat_id: chatId }).then((r) => { FK.chat.upsertChat(r.chat, true); go(); }).catch(() => {});
  },

  onVisibility() {
    if (!FK.state.me) return;
    FK.rt.restart();
    if (document.visibilityState === 'visible') {
      FK.chat.markRead();
      FK.call.onVisible();
      FK.gcall.onVisible();
    } else {
      // "keepalive": die Meldung soll auch noch rausgehen, wenn die App gerade geschlossen wird –
      // ab dann schickt der Server wieder Push-Benachrichtigungen an dieses Gerät
      try {
        fetch('api/?a=sys.away', { method: 'POST', keepalive: true, credentials: 'same-origin', body: '{}',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }).catch(() => {});
      } catch (e) { FK.api('sys.away', {}).catch(() => {}); }
      if (FK.funk.tx) FK.funk.release();
    }
  },
};

/** Für die Android-App erreichbare Funktionen. */
window.FunkkreisApp = {
  openChat: (id) => FK.app.openChat(id),
  isInCall: () => !!FK.call.cur || !!FK.gcall.cur,
};

$(function () {
  $('#authTabs').on('click', 'button', function () { FK.app.setAuthMode($(this).data('mode')); });
  $('#authForm').on('submit', (e) => { e.preventDefault(); FK.app.submitAuth(); });
  document.addEventListener('visibilitychange', () => FK.app.onVisibility());
  // Beim Schließen des Fensters laufende Vorgänge sauber beenden
  window.addEventListener('pagehide', () => { if (FK.call.cur) FK.call.hangup(); });
  FK.app.boot();
});
