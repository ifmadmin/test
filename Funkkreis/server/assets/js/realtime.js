/* ==========================================================================
   Funkkreis – Echtzeit: fragt den Server laufend nach neuen Ereignissen
   (Long-Polling) und verteilt sie an die zuständigen Programmteile.
   ========================================================================== */
FK.rt = {
  cursor: 0,          // ID des letzten verarbeiteten Ereignisses
  running: false,
  xhr: null,
  timer: null,
  backoff: 1000,
  connected: true,

  start(cursor) {
    this.cursor = cursor || 0;
    this.running = true;
    this.backoff = 1000;
    this.loop();
  },

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    if (this.xhr) { this.xhr.abort(); this.xhr = null; }
  },

  /** Laufende Abfrage abbrechen und sofort neu starten (z. B. wenn die App sichtbar wird). */
  restart() {
    if (!this.running) return;
    clearTimeout(this.timer);
    if (this.xhr) { const x = this.xhr; this.xhr = null; x.abort(); }
    this.loop();
  },

  loop() {
    if (!this.running || this.xhr) return;
    const visible = document.visibilityState === 'visible' ? 1 : 0;
    const timeout = ((FK.cfg.poll_timeout || 25) + 20) * 1000;
    const xhr = this.xhr = $.ajax({
      url: 'api/?a=sys.poll&since=' + this.cursor + '&visible=' + visible,
      method: 'GET', dataType: 'json', timeout, cache: false,
    });
    xhr.done((r) => {
      if (this.xhr !== xhr) return;
      this.xhr = null;
      this.backoff = 1000;
      this.setConnected(true);
      if (r.reset) { FK.app.resync(); return; }      // Zähler passt nicht mehr -> alles neu laden
      this.cursor = r.cursor;
      FK.app.setOnline(r.online);
      for (const ev of r.events) {
        try { this.dispatch(ev.type, ev.data); } catch (e) { console.error('Ereignis', ev.type, e); }
      }
      // Long-Polling: sofort weiter. Kurzes Polling (poll_timeout = 0): Pause einlegen.
      const pause = (FK.cfg.poll_timeout || 0) > 0 ? 0 : (FK.cfg.short_poll_ms || 2500);
      this.timer = setTimeout(() => this.loop(), pause);
    });
    xhr.fail((x, status) => {
      if (this.xhr !== xhr) return;                  // absichtlich abgebrochen
      this.xhr = null;
      if (x.status === 401) { FK.app.onLoggedOut(); return; }
      if (status !== 'timeout') this.setConnected(false);
      this.timer = setTimeout(() => this.loop(), this.backoff);
      this.backoff = Math.min(15000, this.backoff * 1.7);
    });
  },

  setConnected(on) {
    if (this.connected === on) return;
    this.connected = on;
    $('#offlineBar').prop('hidden', on);
  },

  /** Ein Ereignis vom Server an den passenden Programmteil weitergeben. */
  dispatch(type, d) {
    switch (type) {
      case 'message': FK.chat.onMessage(d.message); break;
      case 'message_update': FK.chat.onMessageUpdate(d.message); break;
      case 'message_hidden': FK.chat.onMessageHidden(d); break;
      case 'receipt': FK.chat.onReceipt(d); break;
      case 'typing': FK.chat.onTyping(d); break;
      case 'chat': FK.chat.upsertChat(d.chat); break;
      case 'chat_removed': FK.chat.onChatRemoved(d.chat_id); break;
      case 'chat_cleared': FK.chat.onChatCleared(d.chat); break;
      case 'user': FK.app.onUser(d.user); break;
      case 'presence': FK.app.onPresence(d); break;
      case 'ptt_start': FK.funk.onStart(d); break;
      case 'ptt_end': FK.funk.onEnd(d); break;
      // Anrufe: Ereignisse mit group=true gehören zu einem Gruppenanruf
      case 'call_invite': if (d.call.group) FK.gcall.onInvite(d.call); else FK.call.onInvite(d.call); break;
      case 'call_accept': FK.call.onAccept(d); break;
      case 'call_signal': FK.call.onSignal(d); break;
      case 'call_end': if (d.group) FK.gcall.onCallEnd(d); else FK.call.onEnd(d); break;
      case 'call_taken': if (d.group) FK.gcall.onTaken(d); else FK.call.onTaken(d); break;
      case 'gcall_state': FK.gcall.onState(d); break;
      case 'gcall_join': FK.gcall.onJoin(d); break;
      case 'gcall_leave': FK.gcall.onLeave(d); break;
      case 'gcall_signal': FK.gcall.onSignal(d); break;
    }
  },
};

window.addEventListener('online', () => FK.rt.restart());
