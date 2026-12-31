/* ==========================================================================
   Funkkreis – Benachrichtigungen bei geschlossener App (Web-Push)
   und Hinweise zur Installation auf dem iPhone.

   Gilt für Browser und die Web-App auf dem Home-Bildschirm. Die Android-App
   (APK) hat dafür ihren eigenen Hintergrunddienst und nutzt das hier nicht.
   ========================================================================== */
FK.push = {
  reg: null,          // der registrierte Service Worker
  active: false,      // ist dieses Gerät für Benachrichtigungen angemeldet?

  isIos() {
    return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  },
  /** Läuft die Seite als installierte App (vom Home-Bildschirm gestartet)? */
  isStandalone() {
    return navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  },
  /** Kann dieser Browser überhaupt Push empfangen? */
  supported() {
    return !FK.native && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  },

  /**
   * Stand der Dinge für die Einstellungen:
   *   native       Android-App (eigener Dienst)
   *   install      iPhone/iPad im Browser: erst auf den Home-Bildschirm legen
   *   unsupported  Browser oder Server kann es nicht
   *   denied       im Gerät blockiert
   *   on / off
   */
  status() {
    if (FK.native) return 'native';
    if (this.isIos() && !this.isStandalone()) return 'install';
    if (!this.supported() || !FK.cfg.push_key || this.failed) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    return this.active && Notification.permission === 'granted' ? 'on' : 'off';
  },

  /** Beim Start der App: Service Worker anmelden und eine bestehende Erlaubnis auffrischen. */
  async init() {
    if (FK.native || !('serviceWorker' in navigator)) return;
    try {
      this.reg = await navigator.serviceWorker.register('sw.js');
    } catch (e) { return; }
    if (!this.listening) {
      this.listening = true;
      navigator.serviceWorker.addEventListener('message', (e) => {
        if (e.data && e.data.type === 'open-chat' && e.data.chat_id) FK.app.openChat(e.data.chat_id);
      });
    }
    if (this.supported() && FK.cfg.push_key && Notification.permission === 'granted') {
      // Erlaubnis besteht schon: Anmeldung auffrischen. Manche Browser haben keinen
      // Zustelldienst (dann schlägt das fehl oder antwortet nie) – nach 8 s aufgeben.
      try {
        await Promise.race([this.subscribe(), new Promise((res, rej) => setTimeout(() => rej(new Error('timeout')), 8000))]);
      } catch (e) { this.failed = !this.active; }
      if (FK.list.tab === 'settings') FK.settings.render();
    }
  },

  keyBytes() {
    const b64 = FK.cfg.push_key.replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b64 + '==='.slice((b64.length + 3) % 4));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  },

  /** Gerät beim Zustelldienst des Browsers und bei unserem Server anmelden. */
  async subscribe() {
    const reg = this.reg || await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.keyBytes() });
      } catch (e) {
        // Alte Anmeldung mit anderem Server-Schlüssel? Entfernen und neu versuchen.
        const old = await reg.pushManager.getSubscription();
        if (!old) throw e;
        await old.unsubscribe();
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: this.keyBytes() });
      }
    }
    const j = sub.toJSON();
    await FK.api('push.subscribe', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
    this.active = true;
  },

  /**
   * Benachrichtigungen einschalten. Muss direkt aus einem Fingertipp heraus
   * aufgerufen werden – sonst zeigt das iPhone die Rückfrage nicht an.
   */
  async enable() {
    if (!this.supported() || !FK.cfg.push_key) { FK.ui.toast('Dieser Browser unterstützt keine Benachrichtigungen.', 'error'); return false; }
    let perm;
    try { perm = await Notification.requestPermission(); } catch (e) { perm = Notification.permission; }
    if (perm !== 'granted') {
      FK.ui.toast('Benachrichtigungen sind für diese App blockiert. Du kannst sie in den Einstellungen des Geräts erlauben.', 'error');
      return false;
    }
    try {
      await this.subscribe();
      FK.ui.toast('Benachrichtigungen sind eingeschaltet.');
      return true;
    } catch (e) {
      FK.ui.toast((e && e.message && e.error) ? e.message : 'Benachrichtigungen konnten nicht eingerichtet werden.', 'error');
      return false;
    }
  },

  async disable() {
    try {
      const reg = this.reg || await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
    } catch (e) { /* schon abgemeldet */ }
    try { await FK.api('push.unsubscribe', {}); } catch (e) { /* Sitzung evtl. schon beendet */ }
    this.active = false;
    FK.ui.toast('Benachrichtigungen sind ausgeschaltet.');
  },

  /* ---------- Hinweise ----------------------------------------------------- */

  /** Anleitung: Web-App auf den Home-Bildschirm des iPhones legen. */
  showInstallHelp() {
    FK.ui.sheet({
      title: 'Als App aufs iPhone',
      html: '<p class="dialog-text">So liegt ' + FK.esc(FK.cfg.name || 'Funkkreis') + ' wie eine App auf deinem Home-Bildschirm – mit eigenem Symbol und Benachrichtigungen.</p>' +
        '<div class="set-group">' +
        '<div class="set-row"><span class="set-ic">' + FK.icon('share-2') + '</span><span class="set-text"><b>1. Teilen antippen</b><small>Das Symbol mit dem Pfeil nach oben in der Leiste von Safari</small></span></div>' +
        '<div class="set-row"><span class="set-ic">' + FK.icon('plus') + '</span><span class="set-text"><b>2. „Zum Home-Bildschirm“ wählen</b><small>Ggf. in der Liste etwas nach unten scrollen</small></span></div>' +
        '<div class="set-row"><span class="set-ic">' + FK.icon('smartphone') + '</span><span class="set-text"><b>3. Über das neue Symbol öffnen</b><small>Dort einmal anmelden und Benachrichtigungen einschalten</small></span></div>' +
        '</div><p class="hint" style="margin-top:12px">Benachrichtigungen gibt es auf dem iPhone ab iOS 16.4 und nur in der so installierten App, nicht im Browser.</p>',
    });
  },

  /** Einmalige Rückfragen nach dem Anmelden: Installation (iPhone im Browser) bzw. Benachrichtigungen. */
  offer() {
    if (FK.native) return;
    const st = this.status();
    if (st === 'install' && !FK.prefs.get('installHintSeen')) {
      FK.prefs.set('installHintSeen', true);
      setTimeout(() => this.showInstallHelp(), 900);
    } else if (st === 'off' && !FK.prefs.get('pushAsked')) {
      FK.prefs.set('pushAsked', true);
      setTimeout(() => {
        const sheet = FK.ui.sheet({
          title: 'Benachrichtigungen einschalten?',
          html: '<p class="dialog-text">Dann erfährst du von neuen Nachrichten, Funksprüchen und Anrufen, auch wenn die App geschlossen ist.</p>',
          foot: '<button class="btn" data-x="0">Später</button><button class="btn btn-primary" data-x="1">Einschalten</button>',
        });
        sheet.$foot.on('click', 'button', function () {
          const yes = $(this).data('x') === 1;
          const done = yes ? FK.push.enable() : null;      // direkt im Fingertipp starten
          sheet.close();
          if (done) done.then(() => { if (FK.list.tab === 'settings') FK.settings.render(); });
        });
      }, 900);
    }
  },
};
