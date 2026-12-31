/* ==========================================================================
   Funkkreis – Oberflächen-Bausteine: Zurück-Taste, Dialoge, Menüs, Hinweise
   ========================================================================== */

/* ---------- Zurück-Taste ---------------------------------------------------
   Jede geöffnete Ebene (Chat, Dialog, Bildbetrachter …) legt einen Eintrag in
   den Browser-Verlauf. So schließt die Zurück-Taste (auch die von Android)
   immer die oberste Ebene, statt die App zu verlassen.                      */
FK.nav = {
  stack: [],
  waiters: [],
  /** Ebene anmelden; closeFn wird aufgerufen, wenn sie geschlossen werden soll. */
  push(closeFn) {
    const entry = { closeFn };
    this.stack.push(entry);
    history.pushState({ fk: this.stack.length }, '');
    return entry;
  },
  /** Oberste Ebene schließen. Liefert ein Promise, das danach erfüllt wird. */
  back() {
    return new Promise((resolve) => {
      if (!this.stack.length) { resolve(); return; }
      this.waiters.push(resolve);
      history.back();
    });
  },
  /** Schließt genau diese Ebene (und alles, was darüber liegt). */
  async close(entry) {
    while (this.stack.includes(entry)) await this.back();
  },
};
window.addEventListener('popstate', () => {
  const entry = FK.nav.stack.pop();
  if (entry) { try { entry.closeFn(); } catch (e) { console.error(e); } }
  const w = FK.nav.waiters.shift();
  if (w) w();
});

FK.ui = {};

/* ---------- Darstellung (hell/dunkel, Akzentfarbe) ------------------------ */

FK.ui.applyTheme = function () {
  const pref = FK.prefs.get('theme');
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  const accent = FK.prefs.get('accent');
  if (accent && accent !== 'violet') root.setAttribute('data-accent', accent); else root.removeAttribute('data-accent');
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim() || (dark ? '#0d0c14' : '#f3f2f8');
  $('meta[name="theme-color"]').attr('content', bg);
  if (FK.native && FK.native.setTheme) { try { FK.native.setTheme(dark, bg); } catch (e) { /* ältere App-Version */ } }
};
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => FK.ui.applyTheme());

/* ---------- Kurzhinweise --------------------------------------------------- */

FK.ui.toast = function (text, kind) {
  const $t = $('<div class="toast' + (kind === 'error' ? ' is-error' : '') + '"></div>').text(text).appendTo('#toasts');
  setTimeout(() => { $t.addClass('is-out'); setTimeout(() => $t.remove(), 300); }, kind === 'error' ? 4200 : 2600);
};
/** Zeigt die Fehlermeldung einer fehlgeschlagenen API-Anfrage. */
FK.ui.error = function (err) {
  if (err && err.error === 'aborted') return;
  FK.ui.toast((err && err.message) || 'Das hat leider nicht geklappt.', 'error');
};

/** Einblendung oben: neue Nachricht aus einem anderen Chat. */
FK.ui.note = function (opts) {
  $('.note').remove();
  const $n = $('<button class="note">' + opts.avatar +
    '<span class="note-text"><b></b><span></span></span></button>');
  $n.find('b').text(opts.title);
  $n.find('.note-text span').text(opts.text);
  $n.on('click', () => { $n.remove(); if (opts.onClick) opts.onClick(); });
  $n.appendTo('body');
  setTimeout(() => { $n.addClass('is-out'); setTimeout(() => $n.remove(), 300); }, 4200);
};

/* ---------- Dialog / Bottom-Sheet ----------------------------------------- */

/**
 * Öffnet ein Blatt (unten auf dem Handy, mittig am PC).
 * opts: { title, html, foot, full, flush, className, onClose, noHead }
 * Rückgabe: { $el, $body, close() }
 */
FK.ui.sheet = function (opts) {
  const $layer = $(
    '<div class="layer ' + (opts.className || '') + '">' +
      '<div class="sheet' + (opts.full ? ' is-full' : '') + '" role="dialog" aria-modal="true">' +
        '<div class="sheet-grip"></div>' +
        (opts.noHead ? '' :
          '<div class="sheet-head"><h3></h3><button class="icon-btn sheet-x" title="Schließen">' + FK.icon('x') + '</button></div>') +
        '<div class="sheet-body scroll' + (opts.flush ? ' flush' : '') + '"></div>' +
        (opts.foot ? '<div class="sheet-foot"></div>' : '') +
      '</div>' +
    '</div>'
  );
  $layer.find('.sheet-head h3').text(opts.title || '');
  $layer.find('.sheet-body').html(opts.html || '');
  if (opts.foot) $layer.find('.sheet-foot').html(opts.foot);
  $('#layers').append($layer);

  let closed = false;
  const entry = FK.nav.push(() => {
    closed = true;
    $layer.addClass('is-closing');
    setTimeout(() => $layer.remove(), 180);
    if (opts.onClose) opts.onClose();
  });
  const api = {
    $el: $layer,
    $body: $layer.find('.sheet-body'),
    $foot: $layer.find('.sheet-foot'),
    setTitle: (t) => $layer.find('.sheet-head h3').text(t),
    close: () => (closed ? Promise.resolve() : FK.nav.close(entry)),
  };
  $layer.on('click', (e) => { if (e.target === $layer[0]) api.close(); });
  $layer.find('.sheet-x').on('click', () => api.close());
  return api;
};

/**
 * Auswahlmenü. items: [{ icon, label, sub, danger, action }]
 * Die gewählte Aktion läuft, nachdem das Menü geschlossen ist.
 */
FK.ui.menu = function (items, opts) {
  opts = opts || {};
  const html = (opts.before || '') + '<div class="menu-list">' + items.filter(Boolean).map((it, i) =>
    '<button class="menu-item' + (it.danger ? ' is-danger' : '') + '" data-i="' + i + '">' + FK.icon(it.icon) +
    '<span>' + FK.esc(it.label) + (it.sub ? '<small>' + FK.esc(it.sub) + '</small>' : '') + '</span></button>').join('') + '</div>';
  const list = items.filter(Boolean);
  const sheet = FK.ui.sheet({ title: opts.title || '', noHead: !opts.title, html, flush: true, className: 'is-menu' });
  sheet.$body.on('click', '.menu-item', async function () {
    const it = list[+$(this).data('i')];
    await sheet.close();
    if (it && it.action) it.action();
  });
  return sheet;
};

/** Rückfrage. Liefert true/false. */
FK.ui.confirm = function (text, okLabel, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let result = false;
    const sheet = FK.ui.sheet({
      title: opts.title || 'Bist du sicher?',
      html: '<p class="dialog-text"></p>',
      foot: '<button class="btn" data-x="0">Abbrechen</button><button class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" data-x="1"></button>',
      onClose: () => resolve(result),
    });
    sheet.$body.find('.dialog-text').text(text);
    sheet.$foot.find('[data-x="1"]').text(okLabel || 'OK');
    sheet.$foot.on('click', 'button', function () { result = $(this).data('x') === 1; sheet.close(); });
  });
};

/** Texteingabe. Liefert den Text oder null. opts: { value, placeholder, okLabel, maxlength, type, multiline, hint } */
FK.ui.prompt = function (title, opts) {
  opts = opts || {};
  return new Promise((resolve) => {
    let result = null;
    const input = opts.multiline
      ? '<textarea class="input" rows="3"></textarea>'
      : '<input class="input" type="' + (opts.type || 'text') + '">';
    const sheet = FK.ui.sheet({
      title,
      html: '<label class="field">' + input + '</label>' + (opts.hint ? '<p class="hint">' + FK.esc(opts.hint) + '</p>' : ''),
      foot: '<button class="btn" data-x="0">Abbrechen</button><button class="btn btn-primary" data-x="1"></button>',
      onClose: () => resolve(result),
    });
    const $in = sheet.$body.find('.input').val(opts.value || '').attr({ placeholder: opts.placeholder || '', maxlength: opts.maxlength || 200 });
    sheet.$foot.find('[data-x="1"]').text(opts.okLabel || 'Speichern');
    const done = (ok) => { result = ok ? String($in.val()).trim() : null; sheet.close(); };
    sheet.$foot.on('click', 'button', function () { done($(this).data('x') === 1); });
    if (!opts.multiline) $in.on('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } });
    setTimeout(() => $in.trigger('focus'), 250);
  });
};

/**
 * Auswahl von Benutzern oder Chats aus einer Liste.
 * opts: { title, items: [{ id, avatar, title, sub }], multi, okLabel, empty }
 * Liefert ein Array der gewählten IDs oder null.
 */
FK.ui.pick = function (opts) {
  return new Promise((resolve) => {
    let result = null;
    const chosen = new Set();
    const sheet = FK.ui.sheet({
      title: opts.title,
      full: true,
      flush: true,
      html: '<div class="search">' + FK.icon('search') + '<input type="search" placeholder="Suchen" autocomplete="off"></div><div class="pick-list"></div>',
      foot: opts.multi ? '<button class="btn btn-primary" data-ok disabled></button>' : '',
      onClose: () => resolve(result),
    });
    const $list = sheet.$body.find('.pick-list');
    const render = (term) => {
      const t = (term || '').toLowerCase();
      const items = opts.items.filter((it) => !t || (it.title + ' ' + (it.sub || '')).toLowerCase().includes(t));
      $list.html(items.length ? items.map((it) =>
        '<button class="row' + (chosen.has(it.id) ? ' is-checked' : '') + '" data-id="' + it.id + '">' + it.avatar +
        '<span class="row-main"><span class="row-top"><span class="row-title">' + FK.esc(it.title) + '</span></span>' +
        (it.sub ? '<span class="row-bottom"><span class="row-preview">' + FK.esc(it.sub) + '</span></span>' : '') + '</span>' +
        (opts.multi ? '<span class="row-check">' + FK.icon('check') + '</span>' : '') + '</button>').join('')
        : '<div class="empty">' + FK.icon('search') + FK.esc(opts.empty || 'Nichts gefunden') + '</div>');
    };
    const updateOk = () => sheet.$foot.find('[data-ok]').prop('disabled', !chosen.size)
      .text((opts.okLabel || 'Auswählen') + (chosen.size ? ' (' + chosen.size + ')' : ''));
    render('');
    updateOk();
    sheet.$body.find('input').on('input', function () { render(this.value); });
    $list.on('click', '.row', function () {
      const id = +$(this).data('id');
      if (!opts.multi) { result = [id]; sheet.close(); return; }
      if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
      $(this).toggleClass('is-checked', chosen.has(id));
      updateOk();
    });
    sheet.$foot.on('click', '[data-ok]', () => { result = [...chosen]; sheet.close(); });
  });
};

/** Langes Drücken (Handy) bzw. Rechtsklick (PC) auf Elemente, die zu selector passen. */
FK.ui.longPress = function ($root, selector, handler) {
  let timer = null, startX = 0, startY = 0, fired = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  $root.on('touchstart', selector, function (e) {
    const t = e.originalEvent.touches[0];
    startX = t.clientX; startY = t.clientY; fired = false;
    const el = this;
    cancel();
    timer = setTimeout(() => {
      fired = true;
      if (navigator.vibrate) navigator.vibrate(12);
      handler.call(el, e);
    }, 430);
  });
  $root.on('touchmove', selector, (e) => {
    const t = e.originalEvent.touches[0];
    if (Math.abs(t.clientX - startX) > 10 || Math.abs(t.clientY - startY) > 10) cancel();
  });
  $root.on('touchend touchcancel', selector, (e) => {
    cancel();
    if (fired) { e.preventDefault(); fired = false; }
  });
  $root.on('contextmenu', selector, function (e) {
    e.preventDefault();
    if (!FK.isTouch()) handler.call(this, e);
  });
};

/** Text in die Zwischenablage kopieren. */
FK.ui.copy = async function (text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    const $t = $('<textarea style="position:fixed;opacity:0"></textarea>').val(text).appendTo('body');
    $t[0].select();
    try { document.execCommand('copy'); } catch (e2) { /* nicht unterstützt */ }
    $t.remove();
  }
  FK.ui.toast('Kopiert');
};

/* ---------- iPhone: Platz für die Bildschirmtastatur -------------------------
   Android verkleinert die Seite, wenn die Tastatur erscheint. Das iPhone legt
   die Tastatur über die Seite; ohne Gegenmaßnahme läge das Eingabefeld
   dahinter. Deshalb wird die tatsächlich sichtbare Höhe als CSS-Variable
   --app-h bereitgestellt, an der sich alle bildschirmfüllenden Ebenen ausrichten. */
(function () {
  const vv = window.visualViewport;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!vv || !ios) return;
  const update = () => {
    if (vv.scale > 1.01) return;                       // beim Hineinzoomen nichts verändern
    const root = document.documentElement.style;
    root.setProperty('--app-h', Math.round(vv.height) + 'px');
    root.setProperty('--app-top', Math.round(vv.offsetTop) + 'px');
    if (FK.state.activeChat && FK.chat.nearBottom()) FK.chat.scrollBottom(false);
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
})();
