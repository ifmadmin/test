/* ==========================================================================
   Funkkreis – Einstellungen, Profil, Kontakt-/Gruppeninfo, Verwaltung
   ========================================================================== */
FK.settings = {
  ACCENTS: [['violet', '#5746f5'], ['blue', '#2f6bf2'], ['teal', '#0b9488'], ['green', '#2e9e4f'], ['pink', '#d6409f'], ['orange', '#e2622a']],

  /* ---------- Reiter „Einstellungen“ -------------------------------------- */

  render() {
    const me = FK.state.me;
    if (!me) return;
    const P = FK.prefs;
    const row = (icon, title, sub, right, attrs, cls) =>
      '<' + (attrs ? 'button' : 'div') + ' class="set-row ' + (cls || '') + '" ' + (attrs || '') + '><span class="set-ic ' + (cls || '') + '">' + FK.icon(icon) + '</span>' +
      '<span class="set-text"><b>' + title + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span>' + (right || '') + '</' + (attrs ? 'button' : 'div') + '>';
    const toggle = (key, on) => '<label class="switch"><input type="checkbox" data-pref="' + key + '"' + (on ? ' checked' : '') + '><i></i></label>';
    const chev = '<span class="set-val">' + FK.icon('chevron-right') + '</span>';
    const themeName = { system: 'Wie das Gerät', light: 'Hell', dark: 'Dunkel' }[P.get('theme')];
    const enterSends = P.get('enterSends') === null ? !FK.isTouch() : P.get('enterSends');

    let html =
      '<button class="profile-card" data-act="profile">' + FK.avatar(me, { dot: false }) +
        '<span class="profile-card-text"><b>' + FK.esc(me.name) + '</b><span>' + FK.esc(me.about || '@' + me.username) + '</span></span>' + FK.icon('pencil') + '</button>' +

      '<div class="set-label">Darstellung</div><div class="set-group">' +
        row('moon', 'Design', '', '<span class="set-val">' + themeName + FK.icon('chevron-right') + '</span>', 'data-act="theme"') +
        '<div class="set-row"><span class="set-ic">' + FK.icon('palette') + '</span><span class="set-text"><b>Akzentfarbe</b>' +
          '<span class="swatches">' + this.ACCENTS.map((a) =>
          '<button class="swatch' + (P.get('accent') === a[0] ? ' is-active' : '') + '" data-accent="' + a[0] + '" style="background:' + a[1] + '" title="' + a[0] + '"></button>').join('') + '</span></span></div>' +
      '</div>' +

      '<div class="set-label">Funk</div><div class="set-group">' +
        row('radio', 'Funksprüche automatisch abspielen', 'Eingehende Funksprüche sind sofort live zu hören', toggle('pttAuto', P.get('pttAuto')), '', 'is-funk') +
        row('sun', 'Bildschirm im Funk-Reiter anlassen', '', toggle('wakeLock', P.get('wakeLock')), '', 'is-funk') +
      '</div>' +

      '<div class="set-label">Nachrichten</div><div class="set-group">' +
        row('bell-ring', 'Töne', 'Bei neuen Nachrichten und beim Senden', toggle('sounds', P.get('sounds'))) +
        row('corner-up-left', 'Eingabetaste sendet', 'Umschalt + Eingabe macht eine neue Zeile', toggle('enterSends', enterSends)) +
        this.pushRow(row, chev) +
        row('star', 'Markierte Nachrichten', '', chev, 'data-act="starred"') +
      '</div>' +

      '<div class="set-label">Konto</div><div class="set-group">' +
        row('smartphone', 'Angemeldete Geräte', 'Andere Geräte abmelden', chev, 'data-act="devices"') +
        row('key-round', 'Passwort ändern', '', chev, 'data-act="password"') +
      '</div>';

    if (me.admin) {
      html += '<div class="set-label">Verwaltung</div><div class="set-group">' +
        row('shield', 'Benutzer & Einladungen', 'Einladungscode, Konten sperren, Passwörter zurücksetzen', chev, 'data-act="admin"') + '</div>';
    }
    if (FK.native) {
      const upd = FK.update.available();
      html += '<div class="set-label">Android-App</div><div class="set-group">' +
        row('refresh-cw', 'App-Version ' + FK.esc(FK.update.installedName()),
          upd ? 'Version ' + FK.esc(FK.update.info().name) + ' ist verfügbar – tippen zum Aktualisieren' : 'Tippen, um nach einer neuen Version zu suchen',
          upd ? '<span class="badge">Neu</span>' : chev, 'data-act="update"') +
        row('battery-charging', 'Akku-Optimierung ausschalten', 'Damit Nachrichten und Funk auch im Hintergrund ankommen', chev, 'data-act="battery"') +
        row('bell', 'Benachrichtigungen einrichten', 'Töne und Anzeige in den Android-Einstellungen', chev, 'data-act="native-notify"') +
        row('server', 'Server wechseln', '', chev, 'data-act="server"') + '</div>';
    }
    html += '<div class="set-label">&nbsp;</div><div class="set-group">' +
      row('log-out', 'Abmelden', '', '', 'data-act="logout"', 'is-danger') + '</div>' +
      '<div class="set-foot">' + FK.esc(FK.cfg.name || 'Funkkreis') + ' · Version ' + FK.esc(FK.cfg.version || '') + '<br>Deine Daten liegen auf deinem eigenen Server.</div>';
    $('#settingsBody').html(html);
  },

  /** Zeile „Benachrichtigungen“ – je nach Gerät: einschalten, ausschalten oder Installationshinweis. */
  pushRow(row, chev) {
    switch (FK.push.status()) {
      case 'native': return '';          // die Android-App hat dafür einen eigenen Bereich
      case 'install': return row('smartphone', 'Als App installieren', 'Auf den Home-Bildschirm legen – dann gibt es auch Benachrichtigungen', chev, 'data-act="install"');
      case 'on': return row('bell-ring', 'Benachrichtigungen', 'Eingeschaltet – auch bei geschlossener App', '<span class="set-val">An' + FK.icon('chevron-right') + '</span>', 'data-act="notify-off"');
      case 'off': return row('bell', 'Benachrichtigungen', 'Tippen zum Einschalten – auch bei geschlossener App', '<span class="set-val">Aus' + FK.icon('chevron-right') + '</span>', 'data-act="notify"');
      case 'denied': return row('bell-off', 'Benachrichtigungen', 'Für diese App blockiert – in den Einstellungen des Geräts erlauben', '');
      default: return row('bell-off', 'Benachrichtigungen', 'Auf diesem Gerät nur bei geöffneter App', '');
    }
  },

  /* ---------- Eigenes Profil ---------------------------------------------- */

  showProfile() {
    const me = FK.state.me;
    const sheet = FK.ui.sheet({
      title: 'Mein Profil',
      html: '<div class="profile-hero"><div class="av-edit">' + FK.avatar(me, { dot: false, size: 104 }) +
        '<button class="round-btn" data-x="avatar" title="Bild ändern">' + FK.icon('camera') + '</button></div>' +
        '<p>@' + FK.esc(me.username) + '</p>' +
        (me.avatar ? '<button class="btn btn-ghost btn-s" data-x="noavatar">Bild entfernen</button>' : '') + '</div>' +
        '<label class="field"><span>Anzeigename</span><input type="text" name="name" maxlength="64"></label>' +
        '<label class="field"><span>Info</span><input type="text" name="about" maxlength="190" placeholder="z. B. Werkstatt, Schicht A"></label>',
      foot: '<button class="btn btn-primary" data-x="save">Speichern</button>',
    });
    sheet.$body.find('[name="name"]').val(me.name);
    sheet.$body.find('[name="about"]').val(me.about);
    const setAvatar = async (fileId) => {
      try {
        const r = await FK.api('users.avatar', { file_id: fileId });
        FK.app.onUser(r.user);
        await sheet.close();
        this.showProfile();
      } catch (e) { FK.ui.error(e); }
    };
    sheet.$body.on('click', '[data-x="avatar"]', async () => { const id = await FK.media.pickAvatar(); if (id) setAvatar(id); });
    sheet.$body.on('click', '[data-x="noavatar"]', () => setAvatar(0));
    sheet.$foot.on('click', '[data-x="save"]', async () => {
      try {
        const r = await FK.api('users.profile', { name: sheet.$body.find('[name="name"]').val(), about: sheet.$body.find('[name="about"]').val() });
        FK.app.onUser(r.user);
        sheet.close();
        FK.ui.toast('Profil gespeichert');
      } catch (e) { FK.ui.error(e); }
    });
  },

  /* ---------- Kontaktinfo -------------------------------------------------- */

  showUser(userId) {
    const u = FK.user(userId);
    const me = FK.state.me.id === userId;
    const online = FK.state.online.has(userId);
    const tile = (x, icon, label, cls) => '<button class="action-tile ' + (cls || '') + '" data-x="' + x + '">' + FK.icon(icon) + label + '</button>';
    const sheet = FK.ui.sheet({
      title: 'Kontakt',
      html: '<div class="profile-hero">' + FK.avatar(u, { dot: false, size: 104 }) + '<h3>' + FK.esc(u.name) + '</h3>' +
        '<p>@' + FK.esc(u.username) + (u.admin ? ' · Admin' : '') + '</p>' +
        '<p>' + FK.esc(!u.active ? 'Konto deaktiviert' : (me ? 'Das bist du' : (online ? 'online' : FK.fmtLastSeen(u.last_seen)))) + '</p></div>' +
        (u.about ? '<div class="set-group"><div class="set-row"><span class="set-ic">' + FK.icon('info') + '</span><span class="set-text"><small>Info</small><b>' + FK.esc(u.about) + '</b></span></div></div>' : '') +
        (u.active ? '<div class="action-row">' + tile('chat', 'message-circle', 'Nachricht') +
          (me ? '' : tile('funk', 'radio', 'Funk', 'is-funk') + tile('call', 'phone', 'Anrufen') + tile('video', 'video', 'Video')) + '</div>' : ''),
    });
    if (u.avatar) sheet.$body.find('.profile-hero .av').css('cursor', 'zoom-in').on('click', () => FK.lightbox.open([{ kind: 'image', fileId: u.avatar, title: u.name }], 0));
    sheet.$body.on('click', '.action-tile', async function () {
      const x = $(this).data('x');
      await sheet.close();
      try {
        const r = await FK.api('chats.direct', { user_id: userId });
        FK.chat.upsertChat(r.chat, true);
        if (x === 'funk') { FK.funk.openFor(r.chat.id); return; }
        await FK.chat.open(r.chat.id);
        if (x === 'call') FK.call.start(r.chat.id, false);
        if (x === 'video') FK.call.start(r.chat.id, true);
      } catch (e) { FK.ui.error(e); }
    });
  },

  /* ---------- Chat-/Gruppeninfo ------------------------------------------- */

  showChatInfo(chatId) {
    const chat = FK.state.chats[chatId];
    if (!chat) return;
    if (chat.type === 'direct') { this.showUser(FK.peer(chat).id); return; }
    const meId = FK.state.me.id;
    const admin = chat.role === 'admin';
    const members = chat.members.slice().sort((a, b) => (b.role === 'admin') - (a.role === 'admin') || FK.user(a.id).name.localeCompare(FK.user(b.id).name, 'de'));
    const sheet = FK.ui.sheet({
      title: 'Gruppeninfo', full: true,
      html: '<div class="profile-hero"><div class="av-edit">' + FK.avatar(chat, { dot: false, size: 104 }) +
          (admin ? '<button class="round-btn" data-x="avatar" title="Bild ändern">' + FK.icon('camera') + '</button>' : '') + '</div>' +
          '<h3>' + FK.esc(chat.title) + '</h3><p>' + chat.members.length + ' Mitglieder</p>' +
          (chat.about ? '<p>' + FK.esc(chat.about) + '</p>' : '') + '</div>' +
        '<div class="action-row">' +
          '<button class="action-tile is-funk" data-x="funk">' + FK.icon('radio') + 'Funk</button>' +
          '<button class="action-tile" data-x="gcall">' + FK.icon('phone') + 'Anrufen</button>' +
          '<button class="action-tile" data-x="gvideo">' + FK.icon('video') + 'Video</button>' +
          '<button class="action-tile" data-x="media">' + FK.icon('image') + 'Medien</button>' +
          (admin ? '<button class="action-tile" data-x="rename">' + FK.icon('pencil') + 'Umbenennen</button><button class="action-tile" data-x="about">' + FK.icon('info') + 'Beschreibung</button>' : '') +
        '</div>' +
        '<div class="set-label">Mitglieder</div><div class="set-group">' +
          (admin ? '<button class="set-row" data-x="add"><span class="set-ic">' + FK.icon('user-plus') + '</span><span class="set-text"><b>Mitglieder hinzufügen</b></span></button>' : '') +
          members.map((m) => {
            const u = FK.user(m.id);
            return '<button class="set-row" data-member="' + m.id + '">' + FK.avatar(u, { size: 40, dot: FK.state.online.has(m.id) }) +
              '<span class="set-text"><b>' + FK.esc(m.id === meId ? 'Du' : u.name) + '</b><small>' + FK.esc(u.about || '@' + u.username) + '</small></span>' +
              (m.role === 'admin' ? '<span class="row-tag">Admin</span>' : '') + '</button>';
          }).join('') + '</div>' +
        '<div class="set-label">&nbsp;</div><div class="set-group"><button class="set-row is-danger" data-x="leave"><span class="set-ic is-danger">' + FK.icon('log-out') + '</span><span class="set-text"><b>Gruppe verlassen</b></span></button></div>',
    });
    const reopen = async () => { await sheet.close(); this.showChatInfo(chatId); };
    const update = async (data) => {
      try { const r = await FK.api('chats.update', $.extend({ chat_id: chatId }, data)); FK.chat.upsertChat(r.chat); reopen(); } catch (e) { FK.ui.error(e); }
    };
    sheet.$body.on('click', '[data-x]', async function () {
      const x = $(this).data('x');
      if (x === 'avatar') { const id = await FK.media.pickAvatar(); if (id) update({ avatar: id }); return; }
      await sheet.close();
      if (x === 'funk') FK.funk.openFor(chatId);
      else if (x === 'gcall') FK.gcall.start(chatId, false);
      else if (x === 'gvideo') FK.gcall.start(chatId, true);
      else if (x === 'media') FK.settings.showMedia(chatId);
      else if (x === 'leave') FK.chat.leaveGroup(chatId);
      else if (x === 'rename') {
        const t = await FK.ui.prompt('Gruppenname', { value: chat.title, maxlength: 80 });
        if (t) update({ title: t }); else FK.settings.showChatInfo(chatId);
      } else if (x === 'about') {
        const t = await FK.ui.prompt('Beschreibung', { value: chat.about, maxlength: 190, multiline: true });
        if (t !== null) update({ about: t }); else FK.settings.showChatInfo(chatId);
      } else if (x === 'add') {
        const have = new Set(chat.members.map((m) => m.id));
        const items = Object.values(FK.state.users).filter((u) => u.active && !have.has(u.id)).sort((a, b) => a.name.localeCompare(b.name, 'de'))
          .map((u) => ({ id: u.id, avatar: FK.avatar(u, { dot: false }), title: u.name, sub: '@' + u.username }));
        const ids = await FK.ui.pick({ title: 'Mitglieder hinzufügen', items, multi: true, okLabel: 'Hinzufügen', empty: 'Alle Kontakte sind schon in der Gruppe' });
        if (ids && ids.length) {
          try { const r = await FK.api('chats.add', { chat_id: chatId, user_ids: ids }); FK.chat.upsertChat(r.chat); } catch (e) { FK.ui.error(e); }
        }
        FK.settings.showChatInfo(chatId);
      }
    });
    sheet.$body.on('click', '[data-member]', async function () {
      const uid = +$(this).data('member');
      if (uid === meId) return;
      const m = chat.members.find((x) => x.id === uid);
      const call = (action, data, ok) => FK.api(action, $.extend({ chat_id: chatId, user_id: uid }, data))
        .then((r) => { FK.chat.upsertChat(r.chat); if (ok) FK.ui.toast(ok); FK.settings.showChatInfo(chatId); }).catch(FK.ui.error);
      await sheet.close();
      FK.ui.menu([
        { icon: 'user', label: 'Profil ansehen', action: () => FK.settings.showUser(uid) },
        { icon: 'message-circle', label: 'Nachricht schreiben', action: () => FK.list.openDirect(uid) },
        admin ? (m.role === 'admin'
          ? { icon: 'user-minus', label: 'Admin-Rechte entziehen', action: () => call('chats.role', { role: 'member' }) }
          : { icon: 'crown', label: 'Zum Admin machen', action: () => call('chats.role', { role: 'admin' }) }) : null,
        admin ? { icon: 'user-minus', label: 'Aus der Gruppe entfernen', danger: true, action: () => call('chats.remove', {}, 'Entfernt') } : null,
      ], { title: FK.user(uid).name });
    });
  },

  /** Übersicht aller Fotos, Videos und Dateien eines Chats. */
  async showMedia(chatId) {
    const sheet = FK.ui.sheet({ title: 'Medien & Dateien', full: true, html: '<div class="msg-loader"><span class="spinner"></span></div>' });
    try {
      const r = await FK.api('chats.media', { chat_id: chatId });
      const media = r.messages.filter((m) => (m.type === 'image' || m.type === 'video') && m.file);
      const files = r.messages.filter((m) => m.type === 'file' && m.file);
      let html = '';
      if (media.length) {
        html += '<div class="media-grid">' + media.map((m, i) => '<div class="m-tile" data-i="' + i + '">' +
          (m.file.thumb || m.type === 'image' ? '<img src="' + FK.fileUrl(m.file.id, { thumb: m.file.thumb ? 1 : 0 }) + '" alt="" loading="lazy">' : '') +
          (m.type === 'video' ? FK.icon('play') : '') + '</div>').join('') + '</div>';
      }
      if (files.length) {
        html += '<div class="set-label">Dateien</div><div class="set-group">' + files.map((m) =>
          '<a class="set-row" href="' + FK.fileUrl(m.file.id, { dl: 1 }) + '" download style="text-decoration:none;color:inherit"><span class="set-ic">' + FK.icon('file-text') + '</span>' +
          '<span class="set-text"><b>' + FK.esc(m.file.name) + '</b><small>' + FK.fmtSize(m.file.size) + ' · ' + FK.esc(FK.fmtDay(m.at)) + '</small></span>' + FK.icon('download') + '</a>').join('') + '</div>';
      }
      sheet.$body.html(html || '<div class="empty">' + FK.icon('image') + '<b>Noch nichts geteilt</b>Fotos, Videos und Dateien dieses Chats erscheinen hier.</div>');
      sheet.$body.on('click', '.m-tile', function () {
        FK.lightbox.open(media.map((m) => ({ kind: m.type, fileId: m.file.id, caption: m.body, title: FK.firstName(m.sender_id), sub: FK.fmtDay(m.at) + ', ' + FK.fmtTime(m.at) })), +$(this).data('i'));
      });
    } catch (e) { sheet.close(); FK.ui.error(e); }
  },

  /* ---------- Konto --------------------------------------------------------- */

  async showDevices() {
    const sheet = FK.ui.sheet({ title: 'Angemeldete Geräte', html: '<div class="msg-loader"><span class="spinner"></span></div>' });
    const load = async () => {
      try {
        const r = await FK.api('auth.sessions', {});
        sheet.$body.html('<div class="set-group">' + r.sessions.map((s) =>
          '<div class="set-row"><span class="set-ic">' + FK.icon(/Android|iPhone|Mobil/i.test(s.device) ? 'smartphone' : 'monitor') + '</span>' +
          '<span class="set-text"><b>' + FK.esc(s.device || 'Unbekanntes Gerät') + '</b><small>' + (s.current ? 'Dieses Gerät' : 'Zuletzt aktiv: ' + FK.esc(FK.fmtDay(s.used)) + ', ' + FK.fmtTime(s.used)) + '</small></span>' +
          (s.current ? '' : '<button class="btn btn-danger btn-s" data-id="' + s.id + '">Abmelden</button>') + '</div>').join('') + '</div>');
      } catch (e) { sheet.close(); FK.ui.error(e); }
    };
    sheet.$body.on('click', '[data-id]', async function () {
      try { await FK.api('auth.revoke', { id: +$(this).data('id') }); load(); } catch (e) { FK.ui.error(e); }
    });
    load();
  },

  changePassword() {
    const sheet = FK.ui.sheet({
      title: 'Passwort ändern',
      html: '<label class="field"><span>Aktuelles Passwort</span><input type="password" name="old" autocomplete="current-password"></label>' +
        '<label class="field"><span>Neues Passwort</span><input type="password" name="new" autocomplete="new-password" placeholder="mindestens 8 Zeichen"></label>' +
        '<p class="hint">Alle anderen Geräte werden dabei abgemeldet.</p>',
      foot: '<button class="btn btn-primary" data-x="save">Passwort ändern</button>',
    });
    sheet.$foot.on('click', '[data-x="save"]', async () => {
      try {
        await FK.api('auth.password', { old: sheet.$body.find('[name="old"]').val(), new: sheet.$body.find('[name="new"]').val() });
        sheet.close();
        FK.ui.toast('Passwort geändert');
      } catch (e) { FK.ui.error(e); }
    });
  },

  /* ---------- Verwaltung (Admin) ------------------------------------------ */

  async showAdmin() {
    const sheet = FK.ui.sheet({ title: 'Benutzer & Einladungen', full: true, html: '<div class="msg-loader"><span class="spinner"></span></div>' });
    const load = async () => {
      let r;
      try { r = await FK.api('admin.overview', {}); } catch (e) { sheet.close(); FK.ui.error(e); return; }
      FK.cfg.invite_code = r.invite_code;
      sheet.$body.html(
        '<div class="set-label">Einladungscode</div>' +
        '<div class="code-box"><span>' + (r.invite_code ? FK.esc(r.invite_code) : '– gesperrt –') + '</span>' +
          '<span><button class="icon-btn" data-x="copy" title="Kopieren">' + FK.icon('copy') + '</button><button class="icon-btn" data-x="newcode" title="Neuen Code erzeugen">' + FK.icon('refresh-cw') + '</button></span></div>' +
        '<p class="hint" style="margin:8px 4px 0">Wer sich registrieren möchte, braucht diesen Code. ' +
          '<a href="#" data-x="lock">' + (r.invite_code ? 'Registrierung sperren' : '') + '</a></p>' +
        '<div class="set-label">' + r.users.length + ' Benutzer</div><div class="set-group">' + r.users.map((u) =>
          '<button class="set-row" data-user="' + u.id + '">' + FK.avatar(u, { size: 40, dot: false }) +
          '<span class="set-text"><b>' + FK.esc(u.name) + '</b><small>@' + FK.esc(u.username) + ' · ' + u.devices + (u.devices === 1 ? ' Gerät' : ' Geräte') + '</small></span>' +
          (!u.active ? '<span class="row-tag" style="background:var(--danger-soft);color:var(--danger)">Gesperrt</span>' : (u.admin ? '<span class="row-tag">Admin</span>' : '')) + '</button>').join('') + '</div>' +
        '<div class="set-foot">' + r.stats.messages + ' Nachrichten · ' + r.stats.chats + ' Chats · ' + r.stats.files + ' Dateien (' + FK.fmtSize(r.stats.bytes) + ')</div>');
      sheet.$body.off('click').on('click', '[data-x]', async function (e) {
        e.preventDefault();
        const x = $(this).data('x');
        if (x === 'copy') FK.ui.copy(r.invite_code);
        if (x === 'newcode') { try { await FK.api('admin.invite', { generate: true }); FK.ui.toast('Neuer Code erzeugt – der alte gilt nicht mehr.'); load(); } catch (err) { FK.ui.error(err); } }
        if (x === 'lock') { try { await FK.api('admin.invite', { code: '' }); load(); } catch (err) { FK.ui.error(err); } }
      }).on('click', '[data-user]', async function () {
        const u = r.users.find((x) => x.id === +$(this).data('user'));
        if (u.id === FK.state.me.id) { FK.ui.toast('Das bist du selbst.'); return; }
        const act = (action, data, ok) => FK.api(action, $.extend({ user_id: u.id }, data)).then(() => { FK.ui.toast(ok); FK.settings.showAdmin(); }).catch(FK.ui.error);
        await sheet.close();
        FK.ui.menu([
          { icon: 'key-round', label: 'Neues Passwort setzen', action: async () => {
            const pw = await FK.ui.prompt('Neues Passwort für ' + u.name, { placeholder: 'mindestens 8 Zeichen', okLabel: 'Setzen', hint: 'Der Benutzer wird auf allen Geräten abgemeldet.' });
            if (pw) act('admin.password', { password: pw }, 'Passwort gesetzt'); else FK.settings.showAdmin();
          } },
          u.admin ? { icon: 'user-minus', label: 'Admin-Rechte entziehen', action: () => act('admin.role', { admin: false }, 'Geändert') }
            : { icon: 'crown', label: 'Zum Administrator machen', action: () => act('admin.role', { admin: true }, 'Geändert') },
          u.active ? { icon: 'ban', label: 'Konto sperren', sub: 'Meldet den Benutzer überall ab', danger: true, action: () => act('admin.active', { active: false }, 'Konto gesperrt') }
            : { icon: 'circle-check', label: 'Konto freischalten', action: () => act('admin.active', { active: true }, 'Konto freigeschaltet') },
        ], { title: u.name });
      });
    };
    load();
  },

  chooseTheme() {
    const set = (v) => { FK.prefs.set('theme', v); FK.ui.applyTheme(); this.render(); };
    FK.ui.menu([
      { icon: 'smartphone', label: 'Wie das Gerät', action: () => set('system') },
      { icon: 'sun', label: 'Hell', action: () => set('light') },
      { icon: 'moon', label: 'Dunkel', action: () => set('dark') },
    ], { title: 'Design' });
  },
};

/* ---------- Bedienung ------------------------------------------------------ */
$(function () {
  const S = FK.settings;
  const $body = $('#settingsBody');
  $body.on('click', '[data-act]', async function () {
    switch ($(this).data('act')) {
      case 'profile': S.showProfile(); break;
      case 'theme': S.chooseTheme(); break;
      case 'starred': FK.chat.showStarred(); break;
      case 'devices': S.showDevices(); break;
      case 'password': S.changePassword(); break;
      case 'admin': S.showAdmin(); break;
      case 'notify':
        await FK.push.enable();        // muss direkt aus dem Fingertipp heraus starten
        S.render();
        break;
      case 'notify-off':
        if (await FK.ui.confirm('Du erfährst dann auf diesem Gerät nur noch von neuen Nachrichten, solange die App geöffnet ist.', 'Ausschalten', { title: 'Benachrichtigungen ausschalten?' })) {
          await FK.push.disable();
          S.render();
        }
        break;
      case 'install': FK.push.showInstallHelp(); break;
      case 'update':
        if (FK.update.available()) FK.update.offer(true); else FK.update.check(true);
        break;
      case 'battery': try { FK.native.openBatterySettings(); } catch (e) { /* ältere App */ } break;
      case 'native-notify': try { FK.native.openNotificationSettings(); } catch (e) { /* ältere App */ } break;
      case 'server':
        if (await FK.ui.confirm('Du wirst abgemeldet und kannst danach eine andere Server-Adresse eingeben.', 'Server wechseln', { title: 'Server wechseln?' })) {
          try { await FK.api('auth.logout', {}); } catch (e) { /* trotzdem wechseln */ }
          try { FK.native.resetServer(); } catch (e) { /* ältere App */ }
        }
        break;
      case 'logout':
        if (await FK.ui.confirm('Du erhältst auf diesem Gerät dann keine Nachrichten mehr.', 'Abmelden', { danger: true, title: 'Abmelden?' })) FK.app.logout();
        break;
    }
  });
  $body.on('click', '.swatch', function (e) {
    e.stopPropagation();
    FK.prefs.set('accent', $(this).data('accent'));
    FK.ui.applyTheme();
    S.render();
  });
  $body.on('change', '[data-pref]', function () {
    FK.prefs.set($(this).data('pref'), this.checked);
    if ($(this).data('pref') === 'sounds' && this.checked) FK.sound.play('in');
    FK.funk.updateWakeLock();
  });
});
