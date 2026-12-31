/* ==========================================================================
   Funkkreis – Aktualisierung der Android-App

   Liegt auf dem Server eine neuere funkkreis.apk als die installierte App,
   bietet die App "Aktualisieren" an. Ein Fingertipp lädt die Datei und
   startet die Installation (das übernimmt die Android-Hülle, siehe
   MainActivity.startUpdate).

   Im Browser und auf dem iPhone ist das alles nicht nötig – dort ist die
   App immer so aktuell wie der Server.
   ========================================================================== */
FK.update = {
  lastCheck: 0,
  sheet: null,

  /** Angaben des Servers zur abgelegten APK: { code, name, url, size, sha256 } oder null. */
  info() { return FK.cfg.app || null; },

  /** Versionsnummer der installierten App. App-Versionen bis 1.0.1 können sie noch nicht melden. */
  installedCode() {
    try { return FK.native.appVersionCode ? FK.native.appVersionCode() : 2; } catch (e) { return 2; }
  },
  installedName() {
    try { return FK.native.appVersion(); } catch (e) { return ''; }
  },
  available() {
    const a = this.info();
    return !!(FK.native && a && a.code > this.installedCode());
  },
  /** Kann sich diese App-Version selbst aktualisieren? (ab 1.0.2) */
  canInstall() { return !!(FK.native && FK.native.installUpdate); },

  /** Beim Server nachfragen. manual = vom Benutzer angestoßen (dann gibt es immer eine Rückmeldung). */
  async check(manual) {
    if (!FK.native) return;
    this.lastCheck = Date.now();
    try {
      FK.cfg.app = (await FK.api('sys.app', {})).app;
    } catch (e) {
      if (manual) FK.ui.error(e);
      return;
    }
    if (FK.list.tab === 'settings') FK.settings.render();
    if (this.available()) this.offer(manual);
    else if (manual) FK.ui.toast(this.info() ? 'Die App ist auf dem neuesten Stand.' : 'Auf dem Server liegt keine neuere App.');
  },

  /** Hinweis „Neue Version verfügbar“ zeigen (höchstens einmal am Tag, außer force). */
  offer(force) {
    if (!this.available() || this.sheet || FK.call.cur || FK.gcall.cur) return;
    const a = this.info();
    const snooze = FK.prefs.get('updateSnooze');
    if (!force && snooze && snooze.code === a.code && snooze.until > Date.now()) return;
    const self = this.canInstall();
    const body = self
      ? '<p class="dialog-text">Version <b>' + FK.esc(a.name) + '</b> steht bereit (installiert: ' + FK.esc(this.installedName()) + '). ' +
        'Das dauert nur einen Moment, deine Chats bleiben erhalten.</p>' +
        '<div class="update-progress" hidden><div class="update-bar"><i></i></div><small></small></div>'
      : '<p class="dialog-text">Version <b>' + FK.esc(a.name) + '</b> steht bereit. Dieses eine Mal muss die App noch von Hand neu installiert werden – ' +
        'ab dann genügt ein Fingertipp.</p>' +
        '<div class="set-group">' +
        '<div class="set-row"><span class="set-ic">' + FK.icon('download') + '</span><span class="set-text"><b>1. Herunterladen</b><small>Unten antippen; die Datei landet bei den Downloads</small></span></div>' +
        '<div class="set-row"><span class="set-ic">' + FK.icon('trash-2') + '</span><span class="set-text"><b>2. Diese App deinstallieren</b><small>Deine Chats liegen auf dem Server und bleiben erhalten</small></span></div>' +
        '<div class="set-row"><span class="set-ic">' + FK.icon('smartphone') + '</span><span class="set-text"><b>3. Heruntergeladene Datei öffnen</b><small>Installieren und wieder anmelden</small></span></div></div>';
    const sheet = this.sheet = FK.ui.sheet({
      title: 'Neue Version verfügbar',
      html: body,
      foot: '<button class="btn" data-x="0">Später</button><button class="btn btn-primary" data-x="1">' + (self ? 'Aktualisieren' : 'Herunterladen') + '</button>',
      onClose: () => { this.sheet = null; },
    });
    sheet.$foot.on('click', 'button', (e) => {
      if ($(e.currentTarget).data('x') !== 1) {
        FK.prefs.set('updateSnooze', { code: a.code, until: Date.now() + 24 * 3600 * 1000 });
        sheet.close();
        return;
      }
      if (self) {
        this.progress('Wird heruntergeladen …', 0);
        sheet.$foot.find('button').prop('disabled', true);
        try { FK.native.installUpdate(a.url, a.sha256 || ''); } catch (err) { this.onNative('error', 'Die Aktualisierung konnte nicht gestartet werden.'); }
      } else {
        // Ältere App-Version: Datei über den normalen Download holen
        const link = document.createElement('a');
        link.href = a.url;
        link.download = 'funkkreis.apk';
        document.body.appendChild(link);
        link.click();
        link.remove();
        FK.ui.toast('Download gestartet – danach die Schritte 2 und 3 ausführen.');
      }
    });
  },

  progress(text, percent) {
    if (!this.sheet) return;
    const $p = this.sheet.$body.find('.update-progress').prop('hidden', false);
    $p.find('small').text(text);
    if (percent !== null) $p.find('i').css('width', Math.max(3, Math.min(100, percent)) + '%');
  },

  /** Rückmeldungen der Android-Hülle während der Aktualisierung. */
  onNative(kind, value) {
    if (!this.sheet) return;
    const $btns = this.sheet.$foot.find('button');
    switch (kind) {
      case 'progress':
        this.progress('Wird heruntergeladen … ' + (+value) + ' %', +value);
        break;
      case 'permission':
        this.progress('Bitte erlaube Funkkreis im nächsten Bildschirm, Apps zu installieren, und kehre dann hierher zurück.', 100);
        break;
      case 'installing':
        this.progress('Bitte im Dialog von Android „Aktualisieren“ antippen.', 100);
        $btns.prop('disabled', false).filter('[data-x="1"]').text('Erneut versuchen');
        break;
      case 'error':
        this.progress(value || 'Die Aktualisierung ist fehlgeschlagen.', null);
        this.sheet.$body.find('.update-progress').addClass('is-error');
        $btns.prop('disabled', false).filter('[data-x="1"]').text('Erneut versuchen');
        break;
    }
  },
};

$(function () {
  // Regelmäßig nachsehen: beim Zurückkehren in die App (höchstens stündlich) und alle sechs Stunden
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && FK.state.me && FK.native && Date.now() - FK.update.lastCheck > 3600 * 1000) FK.update.check(false);
  });
  setInterval(() => { if (FK.state.me && FK.native) FK.update.check(false); }, 6 * 3600 * 1000);
});
