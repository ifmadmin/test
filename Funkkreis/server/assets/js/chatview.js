/* ==========================================================================
   Funkkreis – der geöffnete Chat: Nachrichten anzeigen, schreiben, senden
   ========================================================================== */
FK.chat = {
  replyTo: null,        // Nachricht, auf die gerade geantwortet wird
  editing: null,        // Nachricht, die gerade bearbeitet wird
  drafts: {},           // chatId -> angefangener Text
  navEntry: null,
  newBelow: 0,          // neue Nachrichten unterhalb des sichtbaren Bereichs
  unreadFrom: 0,        // ID der ersten ungelesenen Nachricht beim Öffnen

  store(chatId) {
    return FK.state.msgs[chatId] || (FK.state.msgs[chatId] = { list: [], loaded: false, moreBefore: true, atLatest: true });
  },
  active() { return FK.state.chats[FK.state.activeChat] || null; },
  key(m) { return m.id ? String(m.id) : 'c-' + m.client_id; },
  $el(m) { return $('#msgList [data-id="' + this.key(m) + '"]'); },

  /* ---------- Chat-Daten übernehmen --------------------------------------- */

  upsertChat(chat, silent) {
    if (chat.last) FK.normMsg(chat.last);
    FK.state.chats[chat.id] = chat;
    if (!silent) FK.list.render();
    if (FK.state.activeChat === chat.id) this.renderHead();
    FK.fire('chats');
  },

  /* ---------- Öffnen & Schließen ------------------------------------------ */

  async open(chatId, jumpTo) {
    const st = FK.state;
    const chat = st.chats[chatId];
    if (!chat) return;
    if (st.activeChat !== chatId) {
      this.leaveCurrent();
      st.activeChat = chatId;
      $('#chat').prop('hidden', false);
      $('#mainEmpty').prop('hidden', true);
      $('#msgList').empty();
      this.newBelow = 0;
      this.renderHead();
      this.restoreDraft();
      if (!$('#shell').hasClass('chat-open')) {
        $('#shell').addClass('chat-open');
        this.navEntry = FK.nav.push(() => this.onClosed());
      }
      FK.list.render();
    }
    const s = this.store(chatId);
    const me = chat.members.find((m) => m.id === st.me.id);
    this.unreadFrom = chat.unread > 0 && me ? me.read : 0;
    try {
      if (jumpTo) await this.loadAround(jumpTo);
      else if (!s.loaded || !s.atLatest) await this.loadLatest();
      else { this.renderAll(); this.scrollToStart(); }
    } catch (e) { FK.ui.error(e); }
    this.markRead();
    FK.fire('chat:open', chatId);
  },

  /** Aufräumen, bevor ein anderer Chat geöffnet oder der Chat geschlossen wird. */
  leaveCurrent() {
    if (!FK.state.activeChat) return;
    this.drafts[FK.state.activeChat] = $('#msgInput').val();
    this.cancelRecording();
    this.setContext(null);
    this.toggleEmoji(false);
    this.closeSearch();
    FK.player.stop();
  },

  close() { if (this.navEntry) FK.nav.close(this.navEntry); },

  onClosed() {
    this.leaveCurrent();
    this.navEntry = null;
    FK.state.activeChat = 0;
    $('#shell').removeClass('chat-open');
    $('#msgInput').trigger('blur');
    setTimeout(() => {
      if (!FK.state.activeChat) { $('#chat').prop('hidden', true); $('#mainEmpty').prop('hidden', false); $('#msgList').empty(); }
    }, FK.isWide() ? 0 : 280);
    FK.list.render();
    FK.fire('chat:close');
  },

  restoreDraft() {
    const $in = $('#msgInput').val(this.drafts[FK.state.activeChat] || '');
    this.onInput($in[0], true);
  },

  /* ---------- Kopfzeile ---------------------------------------------------- */

  renderHead() {
    const chat = this.active();
    if (!chat) return;
    $('#chatAvatar').html(FK.avatar(chat, { dot: false }));
    $('#chatTitle').text(FK.chatTitle(chat));
    // Anrufen geht in Einzelchats (zu zweit) und in Gruppen (Gruppenanruf)
    const callable = chat.type === 'group' || !FK.isSelfChat(chat);
    $('#chatCallAudio, #chatCallVideo').prop('hidden', !callable);
    $('#chatCallAudio').attr('title', chat.type === 'group' ? 'Gruppenanruf' : 'Anruf');
    $('#chatCallVideo').attr('title', chat.type === 'group' ? 'Gruppen-Videoanruf' : 'Videoanruf');
    this.renderSub();
  },

  renderSub() {
    const chat = this.active();
    if (!chat) return;
    const $sub = $('#chatSub').removeClass('is-typing is-online');
    const live = FK.state.live[chat.id];
    // Leiste „Gruppenanruf läuft“ mit Knopf zum Beitreten
    const gc = FK.gcall.of(chat.id);
    $('#chatCall').prop('hidden', !gc);
    if (gc) {
      const inIt = FK.gcall.cur && FK.gcall.cur.id === gc.id;
      const names = gc.participants.map((id) => FK.firstName(id)).join(', ');
      $('#chatCall').html(FK.icon(gc.video ? 'video' : 'phone') + '<span><b>' + (gc.video ? 'Gruppen-Videoanruf' : 'Gruppenanruf') + ' läuft</b><small>' + FK.esc(names) + '</small></span>' +
        '<button class="btn btn-s" id="chatCallJoin">' + (inIt ? 'Zum Anruf' : 'Beitreten') + '</button>');
    }
    $('#chatLive').prop('hidden', !live);
    if (live) {
      $('#chatLive').html(FK.icon('radio') + '<span>' + FK.esc(FK.user(live.userId).name) + ' funkt gerade …</span><span class="live-eq"><i></i><i></i><i></i><i></i></span>');
    }
    const typing = this.typingText(chat.id, false);
    if (typing) { $sub.addClass('is-typing').text(typing); return; }
    if (chat.type === 'group') {
      const names = chat.members.map((m) => FK.firstName(m.id));
      $sub.text(names.length > 6 ? chat.members.length + ' Mitglieder' : names.join(', '));
    } else if (FK.isSelfChat(chat)) {
      $sub.text('Nachrichten an dich selbst');
    } else {
      const p = FK.peer(chat);
      if (!p.active) $sub.text('Konto deaktiviert');
      else if (FK.state.online.has(p.id)) $sub.addClass('is-online').text('online');
      else $sub.text(FK.fmtLastSeen(p.last_seen));
    }
  },

  /** „schreibt …“-Text für einen Chat (leer, wenn niemand tippt). */
  typingText(chatId, short) {
    const t = FK.state.typing[chatId];
    if (!t) return '';
    const now = Date.now();
    const ids = Object.keys(t).filter((id) => t[id].until > now);
    if (!ids.length) return '';
    const chat = FK.state.chats[chatId];
    const verb = t[ids[0]].kind === 'audio' ? 'nimmt auf …' : 'schreibt …';
    if (chat && chat.type === 'group') {
      return ids.length > 1 ? ids.length + ' schreiben …' : FK.firstName(+ids[0]) + ' ' + verb;
    }
    return verb;
  },

  /* ---------- Nachrichten laden ------------------------------------------- */

  async loadLatest() {
    const chatId = FK.state.activeChat;
    const s = this.store(chatId);
    $('#msgLoader').prop('hidden', false);
    try {
      const r = await FK.api('messages.list', { chat_id: chatId, limit: 50 });
      const pending = s.list.filter((m) => !m.id);
      s.list = r.messages.map(FK.normMsg).concat(pending);
      s.loaded = true;
      s.atLatest = true;
      s.moreBefore = r.more_before;
    } finally {
      $('#msgLoader').prop('hidden', true);
    }
    if (FK.state.activeChat === chatId) { this.renderAll(); this.scrollToStart(); }
  },

  async loadOlder() {
    const chatId = FK.state.activeChat;
    const s = this.store(chatId);
    const first = s.list.find((m) => m.id);
    if (!first || !s.moreBefore || s.busy) return;
    s.busy = true;
    $('#msgLoader').prop('hidden', false);
    try {
      const r = await FK.api('messages.list', { chat_id: chatId, before: first.id, limit: 50 });
      s.moreBefore = r.more_before;
      s.list = r.messages.map(FK.normMsg).concat(s.list);
      if (FK.state.activeChat === chatId) {
        const box = $('#messages')[0];
        const oldH = box.scrollHeight, oldTop = box.scrollTop;
        this.renderAll();
        box.scrollTop = oldTop + (box.scrollHeight - oldH);     // Blickposition halten
      }
    } catch (e) { /* beim nächsten Scrollen erneut */ } finally {
      s.busy = false;
      $('#msgLoader').prop('hidden', true);
    }
  },

  async loadNewer() {
    const chatId = FK.state.activeChat;
    const s = this.store(chatId);
    const real = s.list.filter((m) => m.id);
    if (s.atLatest || s.busy || !real.length) return;
    s.busy = true;
    try {
      const r = await FK.api('messages.list', { chat_id: chatId, after: real[real.length - 1].id, limit: 50 });
      s.list = s.list.concat(r.messages.map(FK.normMsg));
      s.atLatest = !r.more_after;
      if (FK.state.activeChat === chatId) {
        const box = $('#messages')[0];
        const top = box.scrollTop;
        this.renderAll();
        box.scrollTop = top;
      }
    } catch (e) { /* später erneut */ } finally { s.busy = false; }
  },

  /** Zu einer bestimmten (älteren) Nachricht springen. */
  async loadAround(msgId) {
    const chatId = FK.state.activeChat;
    const s = this.store(chatId);
    if (!s.list.some((m) => m.id === msgId)) {
      const r = await FK.api('messages.list', { chat_id: chatId, around: msgId });
      s.list = r.messages.map(FK.normMsg);
      s.loaded = true;
      s.moreBefore = r.more_before;
      s.atLatest = !r.more_after;
    }
    if (FK.state.activeChat !== chatId) return;
    this.renderAll();
    this.flash(msgId);
  },

  flash(msgId) {
    const $m = $('#msgList [data-id="' + msgId + '"]');
    if (!$m.length) { FK.ui.toast('Die Nachricht ist nicht mehr vorhanden.'); return; }
    $m[0].scrollIntoView({ block: 'center' });
    $m.removeClass('is-flash');
    void $m[0].offsetWidth;
    $m.addClass('is-flash');
  },

  /* ---------- Nachrichten zeichnen ---------------------------------------- */

  renderAll() {
    const chat = this.active();
    if (!chat) return;
    const s = this.store(chat.id);
    let html = '', prev = null;
    for (const m of s.list) { html += this.sepHtml(m, prev) + this.msgHtml(m, prev, chat); prev = m; }
    if (!s.list.length && s.loaded) {
      html = '<div class="sys-msg"><span>' + (chat.type === 'group' ? 'Noch keine Nachrichten in dieser Gruppe.' : 'Schreib die erste Nachricht 👋') + '</span></div>';
    }
    $('#msgList').html(html);
  },

  /** Tages-Trenner und „Ungelesen“-Trenner vor einer Nachricht. */
  sepHtml(m, prev) {
    let html = '';
    if (!prev || FK.dayKey(prev.at) !== FK.dayKey(m.at)) {
      html += '<div class="day-sep"><span>' + FK.esc(FK.fmtDay(m.at)) + '</span></div>';
    }
    if (this.unreadFrom && m.id > this.unreadFrom && (!prev || prev.id <= this.unreadFrom) && m.sender_id !== FK.state.me.id && m.type !== 'system') {
      html += '<div class="unread-sep" id="unreadSep"><span>Ungelesene Nachrichten</span></div>';
    }
    return html;
  },

  /** Gehört die Nachricht optisch zur vorherigen (gleicher Absender, kurz danach)? */
  isCont(m, prev) {
    return !!prev && prev.sender_id === m.sender_id && prev.type !== 'system' && m.type !== 'system' &&
      FK.dayKey(prev.at) === FK.dayKey(m.at) && Math.abs(m.at - prev.at) < 5 * 60000;
  },

  msgHtml(m, prev, chat) {
    const me = FK.state.me.id;
    const key = this.key(m);
    if (m.type === 'system') {
      return '<div class="sys-msg" data-id="' + key + '"><span>' + FK.esc(FK.systemText(m)) + '</span></div>';
    }
    const mine = m.sender_id === me;
    const cont = this.isCont(m, prev);
    const group = chat.type === 'group';
    const media = (m.type === 'image' || m.type === 'video') && m.file;
    const jumbo = m.type === 'text' && !m.reply && FK.isJumbo(m.body);
    const cls = ['msg', mine ? 'out' : 'in'];
    if (cont) cls.push('cont');
    if (media) cls.push('has-media');
    if (jumbo) cls.push('is-jumbo');
    if (m.failed) cls.push('is-failed');
    if (m.isNew) cls.push('is-new');

    let inner = '';
    if (group && !mine && !cont) inner += '<div class="msg-name">' + FK.esc(FK.user(m.sender_id).name) + '</div>';
    if (m.forwarded) inner += '<div class="msg-fwd">' + FK.icon('forward') + 'Weitergeleitet</div>';
    if (m.reply) {
      const r = m.reply;
      const rText = r.type === 'deleted' ? 'Nachricht gelöscht' : FK.previewText({ type: r.type, body: r.body, sender_id: r.sender_id, meta: {} });
      inner += '<button class="msg-reply' + (r.thumb ? ' has-thumb' : '') + '" data-reply="' + r.id + '"><b>' + FK.esc(r.sender_id === me ? 'Du' : FK.user(r.sender_id).name) + '</b>' +
        '<span>' + FK.esc(rText) + '</span>' + (r.thumb ? '<img src="' + FK.fileUrl(r.thumb, { thumb: 1 }) + '" alt="">' : '') + '</button>';
    }
    inner += this.contentHtml(m, mine);

    const caption = (m.type === 'image' || m.type === 'video' || m.type === 'file') && m.body;
    if (caption) inner += '<div class="msg-text">' + FK.richText(m.body) + '</div>';

    const onMedia = media && !caption;
    const meta = '<span class="msg-meta' + (onMedia ? ' on-media' : '') + '">' +
      (m.starred ? FK.icon('star', 'ic-fill') : '') +
      (m.edited ? '<span>bearbeitet</span>' : '') +
      '<time>' + FK.fmtTime(m.at) + '</time>' +
      (mine && m.type !== 'deleted' ? FK.ticksHtml(FK.msgStatus(m, chat)) : '') + '</span>';

    let reacts = '';
    const keys = Object.keys(m.reactions || {});
    if (keys.length) {
      reacts = '<div class="msg-reacts">' + keys.map((e) => {
        const ids = m.reactions[e];
        return '<button class="react' + (ids.includes(me) ? ' is-mine' : '') + '" data-e="' + FK.esc(e) + '">' + FK.esc(e) + (ids.length > 1 ? '<small>' + ids.length + '</small>' : '') + '</button>';
      }).join('') + '</div>';
    }
    const avatar = group && !mine ? '<div class="msg-av">' + (cont ? '' : FK.avatar(FK.user(m.sender_id), { dot: false })) + '</div>' : '';
    const fail = m.failed ? '<div class="msg-fail">Nicht gesendet – tippen zum Wiederholen</div>' : '';

    return '<div class="' + cls.join(' ') + '" data-id="' + key + '">' + avatar +
      '<div class="msg-col"><div class="bubble">' + inner + meta + '</div>' + reacts + fail + '</div></div>';
  },

  /** Der eigentliche Inhalt je nach Nachrichtenart. */
  contentHtml(m, mine) {
    const f = m.file;
    switch (m.type) {
      case 'deleted':
        return '<div class="msg-deleted">' + FK.icon('ban') + (mine ? 'Du hast diese Nachricht gelöscht' : 'Diese Nachricht wurde gelöscht') + '</div>';
      case 'text':
        return '<div class="msg-text">' + FK.richText(m.body) + '</div>';
      case 'image':
      case 'video': {
        if (!f) return '<div class="msg-deleted">' + FK.icon('image') + 'Datei nicht mehr vorhanden</div>';
        const ratio = f.w && f.h ? Math.max(0.6, Math.min(2.1, f.w / f.h)) : 1.33;
        const width = Math.round(ratio >= 1 ? 272 : Math.max(168, 272 * ratio));
        const src = m.localUrl && m.type === 'image' ? m.localUrl : (f.id ? FK.fileUrl(f.id, { thumb: f.thumb ? 1 : 0 }) : '');
        const img = m.type === 'video' && !f.thumb && !m.localThumb ? '' : '<img src="' + (m.localThumb || src) + '" alt="" loading="lazy">';
        let over = '';
        if (m.pending || m.failed) over = this.progressHtml(m);
        else if (m.type === 'video') over = '<span class="m-play">' + FK.icon('play') + '</span><span class="m-dur">' + FK.icon('video') + FK.fmtDuration(f.duration) + '</span>';
        return '<div class="m-' + (m.type === 'image' ? 'img' : 'video') + '" style="width:' + width + 'px;aspect-ratio:' + ratio.toFixed(3) + '">' + img + over + '</div>';
      }
      case 'audio':
      case 'ptt':
        if (!f || !f.id) return '<div class="msg-deleted">' + FK.icon('mic') + (m.pending ? 'Sprachnachricht wird gesendet …' : 'Aufnahme nicht mehr vorhanden') + '</div>';
        return FK.player.html(f, m.meta, { tag: m.type === 'ptt' ? 'ptt' : '' });
      case 'file': {
        if (!f) return '<div class="msg-deleted">' + FK.icon('file') + 'Datei nicht mehr vorhanden</div>';
        const body = '<span class="m-file-ic">' + FK.icon(m.pending ? 'clock' : 'file-text') + '</span><span class="m-file-text"><b>' + FK.esc(f.name) + '</b>' +
          '<small>' + (m.pending ? '<span class="m-pct">wird hochgeladen …</span>' : FK.fmtSize(f.size)) + '</small></span>';
        return f.id ? '<a class="m-file" href="' + FK.fileUrl(f.id, { dl: 1 }) + '" download="' + FK.esc(f.name) + '">' + body + FK.icon('download') + '</a>'
          : '<div class="m-file">' + body + '</div>';
      }
      case 'location': {
        const lat = +m.meta.lat, lng = +m.meta.lng;
        return '<a class="m-loc" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=' + lat + '&mlon=' + lng + '#map=16/' + lat + '/' + lng + '">' +
          '<span class="m-file-ic">' + FK.icon('map-pin') + '</span><span class="m-file-text"><b>Standort</b><small>' + lat.toFixed(5) + ', ' + lng.toFixed(5) +
          (+m.meta.acc ? ' · ±' + Math.round(+m.meta.acc) + ' m' : '') + '</small></span>' + FK.icon('chevron-right') + '</a>';
      }
      case 'call': {
        const meta = m.meta || {};
        const missed = meta.status === 'missed' || meta.status === 'declined';
        const icon = missed ? 'phone-missed' : (mine ? 'phone-outgoing' : 'phone-incoming');
        return '<div class="m-call' + (missed ? ' is-missed' : '') + '" data-video="' + (meta.video ? 1 : 0) + '"><span class="m-call-ic">' + FK.icon(meta.video ? 'video' : icon) + '</span>' +
          '<span><b>' + FK.esc(FK.callText(m).replace('📞 ', '')) + '</b><small>Tippen zum ' + (mine ? 'erneuten Anrufen' : 'Zurückrufen') + '</small></span></div>';
      }
      default:
        return '<div class="msg-deleted">Nicht unterstützte Nachricht</div>';
    }
  },

  progressHtml(m) {
    if (m.failed) return '<span class="m-progress"><span class="ring" style="--p:0">' + FK.icon('rotate-ccw') + '</span></span>';
    return '<span class="m-progress"><span class="ring" style="--p:' + Math.round((m.progress || 0) * 100) + '" title="Abbrechen">' + FK.icon('x') + '</span></span>';
  },

  /** Eine einzelne Nachricht neu zeichnen (nach Bearbeiten, Reaktion, Haken …). */
  redraw(m) {
    const chat = FK.state.chats[m.chat_id];
    if (!chat || FK.state.activeChat !== m.chat_id) return;
    const list = this.store(m.chat_id).list;
    const i = list.indexOf(m);
    const $old = this.$el(m);
    if (i < 0 || !$old.length) return;
    $old.replaceWith(this.msgHtml(m, list[i - 1] || null, chat));
  },

  /** Haken an allen eigenen Nachrichten aktualisieren. */
  refreshTicks() {
    const chat = this.active();
    if (!chat) return;
    const me = FK.state.me.id;
    for (const m of this.store(chat.id).list) {
      if (m.sender_id !== me || !m.id || m.type === 'deleted' || m.type === 'system') continue;
      const status = FK.msgStatus(m, chat);
      if (m._status !== status) {
        m._status = status;
        this.$el(m).find('.msg-meta .ticks').replaceWith(FK.ticksHtml(status));
      }
    }
  },

  /* ---------- Scrollen ----------------------------------------------------- */

  nearBottom() {
    const box = $('#messages')[0];
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  },
  scrollBottom(smooth) {
    const box = $('#messages')[0];
    box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    this.newBelow = 0;
    this.updateToBottom();
  },
  /** Nach dem Öffnen: zur ersten ungelesenen Nachricht, sonst ans Ende. */
  scrollToStart() {
    const sep = document.getElementById('unreadSep');
    if (sep) sep.scrollIntoView({ block: 'start' }); else this.scrollBottom(false);
    // Bilder können nachträglich Höhe bekommen
    setTimeout(() => { if (!document.getElementById('unreadSep') && FK.state.activeChat) this.scrollBottom(false); }, 120);
  },
  updateToBottom() {
    const s = this.active() ? this.store(FK.state.activeChat) : null;
    const show = !!s && (!this.nearBottom() || !s.atLatest);
    $('#toBottom').prop('hidden', !show);
    $('#toBottomBadge').prop('hidden', !this.newBelow).text(this.newBelow);
  },

  onScroll() {
    const chat = this.active();
    if (!chat) return;
    const box = $('#messages')[0];
    const s = this.store(chat.id);
    if (box.scrollTop < 240) this.loadOlder();
    if (this.nearBottom()) {
      if (!s.atLatest) this.loadNewer();
      else { this.newBelow = 0; this.markRead(); }
    }
    this.updateToBottom();
  },

  /* ---------- Gelesen melden ---------------------------------------------- */

  markRead() {
    const chat = this.active();
    if (!chat || document.visibilityState !== 'visible') return;
    const s = this.store(chat.id);
    if (!s.atLatest) return;
    const real = s.list.filter((m) => m.id);
    const lastId = real.length ? real[real.length - 1].id : (chat.last ? chat.last.id : 0);
    const me = chat.members.find((m) => m.id === FK.state.me.id);
    if (chat.unread) { chat.unread = 0; FK.list.render(); }
    if (me && lastId > me.read) {
      me.read = lastId;
      FK.api('chats.read', { chat_id: chat.id, message_id: lastId }).catch(() => {});
    }
  },

  /* ---------- Eingehende Ereignisse --------------------------------------- */

  async onMessage(m) {
    FK.normMsg(m);
    const st = FK.state;
    let chat = st.chats[m.chat_id];
    let fresh = false;
    if (!chat) {
      // Chat ist neu für dieses Gerät (z. B. erste Nachricht von jemandem).
      // Der Server liefert ihn samt Zahl der ungelesenen Nachrichten.
      try { chat = (await FK.api('chats.get', { chat_id: m.chat_id })).chat; this.upsertChat(chat, true); fresh = true; } catch (e) { return; }
    }
    const mine = m.sender_id === st.me.id;
    const s = this.store(m.chat_id);
    const isActive = st.activeChat === m.chat_id;
    const watching = isActive && document.visibilityState === 'visible' && s.atLatest && this.nearBottom();
    const known = s.list.some((x) => x.id === m.id);

    if (!chat.last || m.id >= chat.last.id) { chat.last = m; chat.activity = m.at; }
    if (!mine && m.type !== 'system' && !known && !watching && !fresh) chat.unread++;
    if (m.type !== 'system' && chat.archived && !chat.muted) chat.archived = false;

    if (s.loaded && s.atLatest) this.putMessage(m, !known);
    FK.list.render();
    if (watching) this.markRead();
    else if (isActive && !mine && !known) { this.newBelow++; this.updateToBottom(); }
    if (!mine && !known) FK.app.notify(m, chat, watching);
    FK.fire('message', m);
  },

  /** Nachricht in die Liste einsortieren (neu) oder ersetzen (schon vorhanden / eigene vorläufige). */
  putMessage(m, animate) {
    const s = this.store(m.chat_id);
    const list = s.list;
    let i = list.findIndex((x) => x.id === m.id);
    if (i < 0 && m.client_id) i = list.findIndex((x) => !x.id && x.client_id === m.client_id);
    const isActive = FK.state.activeChat === m.chat_id;
    if (i >= 0) {
      const old = list[i];
      if (old.localUrl && !m.localUrl && m.type === 'image') m.localUrl = old.localUrl;   // kein Flackern beim Bildtausch
      if (old.starred && m.starred === undefined) m.starred = true;
      list[i] = m;
      if (isActive) {
        const $old = this.$el(old);
        if ($old.length) $old.replaceWith(this.msgHtml(m, list[i - 1] || null, FK.state.chats[m.chat_id]));
        this.refreshTicks();
      }
      return;
    }
    // neu: vor den noch nicht gesendeten eigenen Nachrichten einfügen
    let pos = list.findIndex((x) => !x.id);
    if (pos < 0) pos = list.length;
    list.splice(pos, 0, m);
    if (!isActive) return;
    const stick = this.nearBottom() || m.sender_id === FK.state.me.id;
    if (animate) m.isNew = true;
    const html = this.sepHtml(m, list[pos - 1] || null) + this.msgHtml(m, list[pos - 1] || null, FK.state.chats[m.chat_id]);
    m.isNew = false;
    const next = list[pos + 1];
    if (next && this.$el(next).length) this.$el(next).before(html);
    else {
      if (list.length === 1) $('#msgList').empty();
      $('#msgList').append(html);
    }
    if (stick) this.scrollBottom(true);
  },

  onMessageUpdate(m) {
    FK.normMsg(m);
    const chat = FK.state.chats[m.chat_id];
    if (!chat) return;
    if (chat.last && chat.last.id === m.id) { chat.last = m; FK.list.refreshRow(chat.id); }
    const s = this.store(m.chat_id);
    const old = s.list.find((x) => x.id === m.id);
    if (old) { if (old.starred) m.starred = m.type !== 'deleted'; this.putMessage(m, false); }
    if (m.type === 'deleted' && FK.player.fileId && old && old.file && old.file.id === FK.player.fileId) FK.player.stop();
  },

  onMessageHidden(d) {
    const s = this.store(d.chat_id);
    const i = s.list.findIndex((x) => x.id === d.id);
    if (i >= 0) {
      const m = s.list[i];
      s.list.splice(i, 1);
      if (FK.state.activeChat === d.chat_id) this.$el(m).remove();
    }
    if (d.chat) this.upsertChat(d.chat);
  },

  onReceipt(d) {
    const chat = FK.state.chats[d.chat_id];
    if (!chat) return;
    const mem = chat.members.find((x) => x.id === d.user_id);
    if (mem) { mem.read = Math.max(mem.read, d.read); mem.delivered = Math.max(mem.delivered, d.delivered); }
    if (d.user_id === FK.state.me.id && chat.last && d.read >= chat.last.id && chat.unread) {
      chat.unread = 0;                 // auf einem anderen Gerät gelesen
      FK.list.render();
    } else {
      FK.list.refreshRow(chat.id);
    }
    if (FK.state.activeChat === chat.id) this.refreshTicks();
  },

  onTyping(d) {
    const t = FK.state.typing[d.chat_id] || (FK.state.typing[d.chat_id] = {});
    if (d.kind === 'stop') delete t[d.user_id];
    else t[d.user_id] = { kind: d.kind, until: Date.now() + 6000 };
    const refresh = () => {
      FK.list.refreshRow(d.chat_id);
      if (FK.state.activeChat === d.chat_id) this.renderSub();
    };
    refresh();
    if (d.kind !== 'stop') setTimeout(refresh, 6100);
  },

  onChatRemoved(chatId) {
    if (FK.state.activeChat === chatId) { this.close(); FK.ui.toast('Du bist nicht mehr Mitglied dieser Gruppe.'); }
    delete FK.state.chats[chatId];
    delete FK.state.msgs[chatId];
    FK.list.render();
    FK.fire('chats');
  },

  onChatCleared(chat) {
    delete FK.state.msgs[chat.id];
    this.upsertChat(chat);
    if (FK.state.activeChat === chat.id) this.loadLatest().catch(() => {});
  },

  /* ---------- Senden ------------------------------------------------------- */

  /** Legt eine vorläufige eigene Nachricht an, die sofort sichtbar ist. */
  addPending(chatId, data) {
    const m = $.extend({
      id: 0, chat_id: chatId, sender_id: FK.state.me.id, type: 'text', body: '', file: null, reply: null,
      forwarded: false, meta: null, client_id: FK.uid(), at: Date.now(), edited: false, reactions: {}, pending: true,
    }, data);
    const s = this.store(chatId);
    if (s.loaded && !s.atLatest && FK.state.activeChat === chatId) {
      // gerade in alten Nachrichten unterwegs -> erst zurück zum Ende
      s.list.push(m);
      this.loadLatest().catch(() => {});
    } else {
      s.list.push(m);
      if (FK.state.activeChat === chatId) {
        m.isNew = true;
        if (s.list.length === 1) $('#msgList').empty();
        $('#msgList').append(this.sepHtml(m, s.list[s.list.length - 2] || null) + this.msgHtml(m, s.list[s.list.length - 2] || null, FK.state.chats[chatId]));
        m.isNew = false;
        this.scrollBottom(true);
      }
    }
    return m;
  },

  removePending(m) {
    const s = this.store(m.chat_id);
    const i = s.list.indexOf(m);
    if (i >= 0) s.list.splice(i, 1);
    if (FK.state.activeChat === m.chat_id) this.$el(m).remove();
    if (m.localUrl) URL.revokeObjectURL(m.localUrl);
  },

  /** Schickt die Nachricht an den Server; bei Fehlern bleibt sie mit „Wiederholen“ stehen. */
  async deliver(m, payload) {
    m._payload = payload;
    try {
      const r = await FK.api('messages.send', payload);
      const real = FK.normMsg(r.message);
      const chat = FK.state.chats[real.chat_id];
      if (chat && (!chat.last || real.id >= chat.last.id)) { chat.last = real; chat.activity = real.at; }
      this.putMessage(real, false);
      FK.list.render();
      FK.sound.play('out');
    } catch (e) {
      m.pending = false;
      m.failed = true;
      this.redraw(m);
      FK.ui.error(e);
    }
  },

  retry(m) {
    if (!m._payload) { this.removePending(m); return; }
    m.failed = false;
    m.pending = true;
    this.redraw(m);
    this.deliver(m, m._payload);
  },

  replyPreview(m) {
    return { id: m.id, sender_id: m.sender_id, type: m.type, body: (m.body || '').slice(0, 160), thumb: m.file && m.file.thumb ? m.file.id : null };
  },

  async sendText() {
    const chat = this.active();
    const $in = $('#msgInput');
    const body = $in.val().trim();
    if (!chat || !body) return;
    if (this.editing) {
      const target = this.editing;
      this.setContext(null);
      $in.val(''); this.onInput($in[0], true);
      try { await FK.api('messages.edit', { id: target.id, body }); } catch (e) { FK.ui.error(e); }
      return;
    }
    const reply = this.replyTo;
    $in.val(''); this.onInput($in[0], true);
    this.setContext(null);
    this.drafts[chat.id] = '';
    this.sendTyping('stop');
    const m = this.addPending(chat.id, { type: 'text', body, reply: reply ? this.replyPreview(reply) : null });
    this.deliver(m, { chat_id: chat.id, body, reply_to: reply ? reply.id : 0, client_id: m.client_id });
    if (FK.isTouch()) $in.trigger('focus');
  },

  /** Datei (Foto, Video, Dokument, Sprachnachricht) senden. opts: { caption, asFile, voice: {duration, waveform} } */
  async sendFile(chatId, file, opts) {
    opts = opts || {};
    const type = file.type || '';
    const kind = opts.voice ? 'audio' : (!opts.asFile && /^image\//.test(type) ? 'image' : (!opts.asFile && /^video\//.test(type) ? 'video' : 'file'));
    const reply = this.replyTo;
    if (reply && FK.state.activeChat === chatId) this.setContext(null);
    const m = this.addPending(chatId, {
      type: kind, body: opts.caption || '',
      file: { id: 0, kind, name: file.name || 'Datei', size: file.size, w: 0, h: 0, duration: opts.voice ? opts.voice.duration : 0, thumb: false },
      localUrl: kind === 'image' ? URL.createObjectURL(file) : null,
      reply: reply ? this.replyPreview(reply) : null, progress: 0,
    });
    const handle = {};
    m._handle = handle;
    try {
      const item = opts.voice
        ? { blob: file, name: 'Sprachnachricht', kind: 'audio', thumb: null, w: 0, h: 0, duration: opts.voice.duration }
        : await FK.media.prepare(file, { asFile: opts.asFile });
      if (item.kind !== 'image' && item.kind !== 'video' && kind !== 'audio') m.type = m.file.kind = 'file';
      m.file.w = item.w; m.file.h = item.h; m.file.duration = item.duration;
      if (item.thumb && kind === 'video') m.localThumb = URL.createObjectURL(item.thumb);
      this.redraw(m);
      const f = await FK.media.upload(item, {
        handle, hint: opts.voice ? 'audio' : '',
        onProgress: (p) => { m.progress = p; this.$el(m).find('.ring').css('--p', Math.round(p * 100)); },
      });
      const payload = { chat_id: chatId, body: opts.caption || '', file_id: f.id, client_id: m.client_id, reply_to: reply ? reply.id : 0 };
      if (opts.voice) payload.meta = { voice: true, waveform: opts.voice.waveform };
      await this.deliver(m, payload);
    } catch (e) {
      if (e && e.error === 'aborted') { this.removePending(m); return; }
      m.pending = false;
      m.failed = true;
      m._retryFile = { file, opts };
      this.redraw(m);
      FK.ui.error(e);
    }
  },

  /** Vorschau vor dem Senden von Fotos/Videos/Dateien, mit Bildunterschrift. */
  previewAndSend(fileList, asFile) {
    const chat = this.active();
    let files = Array.from(fileList || []).slice(0, 12);
    if (!chat || !files.length) return;
    const tooBig = files.filter((f) => f.size > FK.cfg.max_upload);
    if (tooBig.length) FK.ui.toast('„' + tooBig[0].name + '“ ist zu groß (maximal ' + FK.fmtSize(FK.cfg.max_upload) + ').', 'error');
    files = files.filter((f) => f.size <= FK.cfg.max_upload && f.size > 0);
    if (!files.length) return;
    const urls = [];
    const sheet = FK.ui.sheet({
      title: files.length > 1 ? files.length + ' Dateien senden' : 'Senden an ' + FK.chatTitle(chat),
      html: '<div class="preview-strip"></div><label class="field"><input class="input" type="text" maxlength="1000" placeholder="Bildunterschrift (optional)"></label>',
      foot: '<button class="btn" data-x="0">Abbrechen</button><button class="btn btn-primary" data-x="1">' + FK.icon('send') + 'Senden</button>',
      onClose: () => urls.forEach((u) => URL.revokeObjectURL(u)),
    });
    const draw = () => {
      sheet.$body.find('.preview-strip').html(files.map((f, i) => {
        const single = files.length === 1 ? ' is-single' : '';
        let inner;
        if (!asFile && /^image\//.test(f.type)) { const u = URL.createObjectURL(f); urls.push(u); inner = '<img src="' + u + '" alt="">'; }
        else if (!asFile && /^video\//.test(f.type)) { const u = URL.createObjectURL(f); urls.push(u); inner = '<video src="' + u + '#t=0.5" muted playsinline preload="metadata"' + (single ? ' controls' : '') + '></video>'; }
        else inner = '<div class="preview-file">' + FK.icon('file-text', 'ic-l') + FK.esc(f.name) + '<br>' + FK.fmtSize(f.size) + '</div>';
        return '<div class="preview-item' + (single && inner.indexOf('preview-file') < 0 ? ' is-single' : '') + '">' + inner +
          (files.length > 1 ? '<button class="preview-x" data-i="' + i + '">' + FK.icon('x') + '</button>' : '') + '</div>';
      }).join(''));
    };
    draw();
    sheet.$body.on('click', '.preview-x', function () { files.splice(+$(this).data('i'), 1); draw(); });
    const chatId = chat.id;
    sheet.$foot.on('click', 'button', async function () {
      const ok = $(this).data('x') === 1;
      const caption = String(sheet.$body.find('input').val()).trim();
      await sheet.close();
      if (!ok) return;
      for (let i = 0; i < files.length; i++) {
        await FK.chat.sendFile(chatId, files[i], { caption: i === 0 ? caption : '', asFile });
      }
    });
    sheet.$body.find('input').on('keydown', (e) => { if (e.key === 'Enter') sheet.$foot.find('[data-x="1"]').trigger('click'); });
  },

  sendLocation() {
    const chat = this.active();
    if (!chat) return;
    if (!navigator.geolocation) { FK.ui.toast('Dieses Gerät kann keinen Standort ermitteln.', 'error'); return; }
    FK.ui.toast('Standort wird ermittelt …');
    navigator.geolocation.getCurrentPosition((pos) => {
      const meta = { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: Math.round(pos.coords.accuracy || 0) };
      const m = this.addPending(chat.id, { type: 'location', meta });
      this.deliver(m, { chat_id: chat.id, type: 'location', meta, client_id: m.client_id });
    }, () => FK.ui.toast('Der Standort konnte nicht ermittelt werden. Bitte den Zugriff erlauben.', 'error'),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  },

  /* ---------- Eingabezeile ------------------------------------------------- */

  lastTyping: 0,
  sendTyping(kind) {
    const chat = this.active();
    if (!chat) return;
    const now = Date.now();
    if (kind !== 'stop' && now - this.lastTyping < 3000) return;
    if (kind === 'stop' && !this.lastTyping) return;
    this.lastTyping = kind === 'stop' ? 0 : now;
    FK.api('sys.typing', { chat_id: chat.id, kind }).catch(() => {});
  },

  onInput(el, silent) {
    el.style.height = 'auto';
    el.style.height = Math.min(132, el.scrollHeight) + 'px';
    const has = el.value.trim().length > 0;
    $('#composer').toggleClass('has-text', has);
    $('#btnSend').attr('data-mode', has || this.editing ? 'send' : 'mic').attr('title', has ? 'Senden' : 'Sprachnachricht');
    if (!silent) this.sendTyping(has ? 'text' : 'stop');
  },

  /** Zeigt über der Eingabe an, worauf geantwortet bzw. was bearbeitet wird. */
  setContext(mode, m) {
    this.replyTo = mode === 'reply' ? m : null;
    const wasEditing = this.editing;
    this.editing = mode === 'edit' ? m : null;
    const $ctx = $('#composerContext');
    if (!mode) {
      $ctx.prop('hidden', true).empty();
      if (wasEditing) { $('#msgInput').val(''); this.onInput($('#msgInput')[0], true); }
      return;
    }
    const title = mode === 'edit' ? 'Nachricht bearbeiten' : 'Antwort an ' + (m.sender_id === FK.state.me.id ? 'dich selbst' : FK.user(m.sender_id).name);
    $ctx.html('<div class="ctx-bar"><b>' + FK.esc(title) + '</b><span>' + FK.esc(FK.previewText(m)) + '</span></div>' +
      '<button class="icon-btn" id="ctxClose">' + FK.icon('x') + '</button>').prop('hidden', false);
    const $in = $('#msgInput');
    if (mode === 'edit') $in.val(m.body);
    this.onInput($in[0], true);
    $in.trigger('focus');
  },

  insertAtCursor(text) {
    const el = $('#msgInput')[0];
    const a = el.selectionStart, b = el.selectionEnd;
    el.value = el.value.slice(0, a) + text + el.value.slice(b);
    el.selectionStart = el.selectionEnd = a + text.length;
    this.onInput(el);
  },

  emojiReady: false,
  toggleEmoji(show) {
    const $p = $('#emojiPanel');
    const open = show === undefined ? $p.prop('hidden') : show;
    if (open && !this.emojiReady) {
      this.emojiReady = true;
      FK.emoji.mount($p, (e) => this.insertAtCursor(e));
    }
    $p.prop('hidden', !open);
    $('#btnEmoji').toggleClass('is-on', open).html(FK.icon(open ? 'keyboard' : 'smile'));
    if (open) { $('#msgInput').trigger('blur'); if (this.nearBottom()) setTimeout(() => this.scrollBottom(false), 30); }
  },

  attachMenu() {
    FK.ui.menu([
      { icon: 'image', label: 'Fotos & Videos', sub: 'Aus der Galerie auswählen', action: () => $('#fileMedia').val('').trigger('click') },
      { icon: 'camera', label: 'Kamera', sub: 'Foto aufnehmen', action: () => $('#fileCamera').val('').trigger('click') },
      { icon: 'file-text', label: 'Dokument', sub: 'Beliebige Datei senden', action: () => $('#fileAny').val('').trigger('click') },
      { icon: 'map-pin', label: 'Standort', sub: 'Aktuellen Standort teilen', action: () => this.sendLocation() },
    ], { title: 'Anhängen' });
  },

  /* ---------- Sprachnachricht --------------------------------------------- */

  recChat: 0,
  async startRecording() {
    const chat = this.active();
    if (!chat || FK.recorder.active) return;
    try {
      $('#recBars').empty();
      $('#recTime').text('0:00');
      await FK.recorder.start((ms, level) => {
        $('#recTime').text(FK.fmtDuration(ms));
        const $bars = $('#recBars');
        $bars.append('<i style="height:' + Math.max(10, Math.round(level * 100)) + '%"></i>');
        if ($bars.children().length > 70) $bars.children().first().remove();
        if (ms % 3000 < 90) FK.chat.lastTyping = 0, FK.chat.sendTyping('audio');
      }, FK.cfg.voice_max * 1000);
      this.recChat = chat.id;
      $('#composer').addClass('is-recording');
      $('#recorder').prop('hidden', false);
      this.toggleEmoji(false);
      this.lastTyping = 0;
      this.sendTyping('audio');
    } catch (e) { FK.ui.error(e); }
  },

  async finishRecording() {
    const chatId = this.recChat;
    const rec = await FK.recorder.stop(false);
    this.hideRecorder();
    if (!rec || !chatId) return;
    if (rec.duration < 700 || rec.blob.size < 500) { FK.ui.toast('Zu kurz – bitte länger aufnehmen.'); return; }
    this.sendFile(chatId, rec.blob, { voice: { duration: rec.duration, waveform: rec.waveform } });
  },

  cancelRecording() {
    if (!FK.recorder.active) return;
    FK.recorder.stop(true);
    this.hideRecorder();
  },

  hideRecorder() {
    $('#composer').removeClass('is-recording');
    $('#recorder').prop('hidden', true);
    if (this.lastTyping) this.sendTyping('stop');
    this.recChat = 0;
  },

  /* ---------- Menü einer Nachricht ---------------------------------------- */

  findMsg(key) {
    const chat = this.active();
    if (!chat) return null;
    return this.store(chat.id).list.find((m) => this.key(m) === String(key)) || null;
  },

  msgMenu(m) {
    if (!m || !m.id || m.type === 'system') return;
    const chat = FK.state.chats[m.chat_id];
    const me = FK.state.me.id;
    const mine = m.sender_id === me;
    const deleted = m.type === 'deleted';
    const myReact = Object.keys(m.reactions).find((e) => m.reactions[e].includes(me));
    const before = deleted ? '' :
      '<div class="quick-reacts">' + FK.emoji.QUICK.map((e) => '<button data-e="' + e + '"' + (myReact === e ? ' class="is-mine"' : '') + '>' + e + '</button>').join('') +
      '<button class="more" data-e="+">' + FK.icon('plus') + '</button></div>' +
      '<div class="menu-preview">' + FK.esc(FK.previewText(m)) + '</div>';
    const canEdit = mine && (m.type === 'text' || ((m.type === 'image' || m.type === 'video' || m.type === 'file') && m.file));
    const sheet = FK.ui.menu(deleted ? [
      { icon: 'trash-2', label: 'Für mich entfernen', danger: true, action: () => this.deleteMsg(m, false) },
    ] : [
      { icon: 'reply', label: 'Antworten', action: () => this.setContext('reply', m) },
      m.type !== 'call' ? { icon: 'forward', label: 'Weiterleiten', action: () => this.forward(m) } : null,
      m.body ? { icon: 'copy', label: 'Text kopieren', action: () => FK.ui.copy(m.body) } : null,
      canEdit ? { icon: 'pencil', label: m.type === 'text' ? 'Bearbeiten' : 'Bildunterschrift bearbeiten', action: () => this.setContext('edit', m) } : null,
      { icon: m.starred ? 'star-off' : 'star', label: m.starred ? 'Markierung entfernen' : 'Mit Stern markieren', action: () => this.star(m) },
      m.file && m.file.id ? { icon: 'download', label: 'Herunterladen', action: () => this.download(m.file) } : null,
      mine ? { icon: 'info', label: 'Info', sub: 'Wer hat die Nachricht gelesen?', action: () => this.info(m) } : null,
      { icon: 'trash-2', label: 'Löschen', danger: true, action: () => this.deleteMenu(m, mine || (chat && chat.role === 'admin' && chat.type === 'group')) },
    ], { before });
    sheet.$body.on('click', '.quick-reacts button', async function () {
      let e = String($(this).data('e'));
      await sheet.close();
      if (e === '+') { e = await FK.emoji.pick(); if (!e) return; }
      FK.chat.react(m, e);
    });
  },

  react(m, emoji) {
    const me = FK.state.me.id;
    const has = (m.reactions[emoji] || []).includes(me);
    FK.api('messages.react', { id: m.id, emoji: has ? '' : emoji }).catch(FK.ui.error);
  },

  async star(m) {
    try {
      const r = await FK.api('messages.star', { id: m.id, on: !m.starred });
      m.starred = r.message.starred;
      this.redraw(m);
    } catch (e) { FK.ui.error(e); }
  },

  download(file) {
    const a = document.createElement('a');
    a.href = FK.fileUrl(file.id, { dl: 1 });
    a.download = file.name || '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  },

  deleteMenu(m, canAll) {
    FK.ui.menu([
      canAll ? { icon: 'trash-2', label: 'Für alle löschen', sub: 'Die Nachricht verschwindet bei allen', danger: true, action: () => this.deleteMsg(m, true) } : null,
      { icon: 'eraser', label: 'Für mich löschen', sub: 'Die anderen sehen sie weiterhin', danger: true, action: () => this.deleteMsg(m, false) },
    ], { title: 'Nachricht löschen' });
  },
  deleteMsg(m, all) {
    FK.api('messages.delete', { id: m.id, all }).catch(FK.ui.error);
  },

  async forward(m) {
    const items = FK.sortedChats().filter((c) => c.last || c.type === 'group').map((c) => ({ id: c.id, avatar: FK.avatar(c, { dot: false }), title: FK.chatTitle(c), sub: c.type === 'group' ? c.members.length + ' Mitglieder' : '' }));
    const ids = await FK.ui.pick({ title: 'Weiterleiten an …', items, multi: true, okLabel: 'Weiterleiten', empty: 'Keine Chats' });
    if (!ids || !ids.length) return;
    try {
      await FK.api('messages.forward', { ids: [m.id], chat_ids: ids });
      FK.ui.toast(ids.length > 1 ? 'An ' + ids.length + ' Chats weitergeleitet' : 'Weitergeleitet');
    } catch (e) { FK.ui.error(e); }
  },

  info(m) {
    const chat = FK.state.chats[m.chat_id];
    const others = chat.members.filter((x) => x.id !== FK.state.me.id);
    const row = (x) => {
      const st = x.read >= m.id ? ['Gelesen', 'read'] : (x.delivered >= m.id ? ['Zugestellt', 'delivered'] : ['Gesendet', 'sent']);
      return '<div class="row">' + FK.avatar(FK.user(x.id), { dot: false }) + '<span class="row-main"><span class="row-top"><span class="row-title">' + FK.esc(FK.user(x.id).name) + '</span></span>' +
        '<span class="row-bottom"><span class="row-preview">' + FK.ticksHtml(st[1]) + st[0] + '</span></span></span></div>';
    };
    FK.ui.sheet({
      title: 'Nachrichteninfo', flush: true,
      html: '<div class="menu-preview">' + FK.esc(FK.previewText(m)) + '</div><div class="list-label">Gesendet ' + FK.esc(FK.fmtDay(m.at)) + ' um ' + FK.fmtTime(m.at) + '</div>' +
        (others.length ? others.map(row).join('') : '<div class="empty">Notiz an dich selbst</div>'),
    });
  },

  /* ---------- Chat-Menü, Suche, Markierte ---------------------------------- */

  headMenu() {
    const chat = this.active();
    if (!chat) return;
    const flag = (data) => FK.api('chats.flags', $.extend({ chat_id: chat.id }, data)).then((r) => this.upsertChat(r.chat)).catch(FK.ui.error);
    FK.ui.menu([
      { icon: 'info', label: chat.type === 'group' ? 'Gruppeninfo' : 'Kontaktinfo', action: () => FK.settings.showChatInfo(chat.id) },
      { icon: 'search', label: 'Im Chat suchen', action: () => this.openSearch() },
      { icon: 'image', label: 'Medien & Dateien', action: () => FK.settings.showMedia(chat.id) },
      { icon: 'radio', label: 'Im Funk öffnen', sub: 'Großer Sprechknopf für diesen Chat', action: () => FK.funk.openFor(chat.id) },
      { icon: chat.ptt ? 'volume-x' : 'volume-2', label: chat.ptt ? 'Funk hier nicht mithören' : 'Funk hier mithören', action: () => flag({ ptt: !chat.ptt }) },
      { icon: chat.muted ? 'bell' : 'bell-off', label: chat.muted ? 'Stummschaltung aufheben' : 'Stumm schalten', action: () => flag({ muted: !chat.muted }) },
      { icon: 'eraser', label: 'Verlauf leeren', sub: 'Nur für dich', danger: true, action: () => this.clearChat(chat.id) },
      chat.type === 'group' ? { icon: 'log-out', label: 'Gruppe verlassen', danger: true, action: () => this.leaveGroup(chat.id) } : null,
    ]);
  },

  async clearChat(chatId) {
    if (!await FK.ui.confirm('Alle Nachrichten dieses Chats werden für dich entfernt. Die anderen behalten ihren Verlauf.', 'Verlauf leeren', { danger: true, title: 'Verlauf leeren?' })) return;
    try { const r = await FK.api('chats.clear', { chat_id: chatId }); this.onChatCleared(r.chat); } catch (e) { FK.ui.error(e); }
  },

  async leaveGroup(chatId) {
    if (!await FK.ui.confirm('Du erhältst keine Nachrichten dieser Gruppe mehr.', 'Verlassen', { danger: true, title: 'Gruppe verlassen?' })) return;
    try { await FK.api('chats.leave', { chat_id: chatId }); } catch (e) { FK.ui.error(e); }
  },

  openSearch() {
    $('#chatSearchBar').prop('hidden', false);
    $('#chatSearchInput').val('').trigger('focus');
  },
  closeSearch() {
    $('#chatSearchBar, #chatSearchResults').prop('hidden', true);
    $('#chatSearchResults').empty();
  },
  runSearch: FK.debounce(async function () {
    const chat = FK.chat.active();
    const term = String($('#chatSearchInput').val()).trim();
    const $res = $('#chatSearchResults');
    if (!chat || term.length < 2) { $res.prop('hidden', true).empty(); return; }
    try {
      const r = await FK.api('messages.search', { q: term, chat_id: chat.id });
      $res.prop('hidden', false).html(r.messages.length ? r.messages.map((m) =>
        '<button class="row" data-msg="' + m.id + '">' + FK.avatar(FK.user(m.sender_id), { dot: false }) +
        '<span class="row-main"><span class="row-top"><span class="row-title">' + FK.esc(FK.user(m.sender_id).name) + '</span><span class="row-time">' + FK.fmtListTime(m.at) + '</span></span>' +
        '<span class="row-bottom"><span class="row-preview">' + FK.esc(FK.previewText(m)) + '</span></span></span></button>').join('')
        : '<div class="empty">' + FK.icon('search') + 'Nichts gefunden</div>');
    } catch (e) { FK.ui.error(e); }
  }, 280),

  async showStarred() {
    const sheet = FK.ui.sheet({ title: 'Markierte Nachrichten', full: true, flush: true, html: '<div class="msg-loader"><span class="spinner"></span></div>' });
    try {
      const r = await FK.api('messages.starred', {});
      sheet.$body.html(r.messages.length ? r.messages.map((m) => {
        const chat = FK.state.chats[m.chat_id];
        if (!chat) return '';
        return '<button class="row" data-chat="' + chat.id + '" data-msg="' + m.id + '">' + FK.avatar(chat, { dot: false }) +
          '<span class="row-main"><span class="row-top"><span class="row-title">' + FK.esc(FK.chatTitle(chat)) + '</span><span class="row-time">' + FK.fmtListTime(m.at) + '</span></span>' +
          '<span class="row-bottom"><span class="row-preview">' + FK.esc(FK.firstName(m.sender_id)) + ': ' + FK.esc(FK.previewText(m)) + '</span></span></span></button>';
      }).join('') : '<div class="empty">' + FK.icon('star') + '<b>Noch nichts markiert</b>Halte eine Nachricht gedrückt und wähle „Mit Stern markieren“.</div>');
      sheet.$body.on('click', '.row', async function () {
        const chatId = +$(this).data('chat'), msgId = +$(this).data('msg');
        await sheet.close();
        FK.chat.open(chatId, msgId);
      });
    } catch (e) { sheet.close(); FK.ui.error(e); }
  },

  /** Alle Fotos/Videos des geladenen Verlaufs im Betrachter zeigen. */
  openMedia(m) {
    const list = this.store(m.chat_id).list.filter((x) => x.id && (x.type === 'image' || x.type === 'video') && x.file);
    const items = list.map((x) => ({
      kind: x.type, fileId: x.file.id, caption: x.body,
      title: x.sender_id === FK.state.me.id ? 'Du' : FK.user(x.sender_id).name,
      sub: FK.fmtDay(x.at) + ', ' + FK.fmtTime(x.at),
    }));
    FK.lightbox.open(items, list.indexOf(m));
  },
};

/* ---------- Bedienung ------------------------------------------------------ */
$(function () {
  const C = FK.chat;
  const $list = $('#msgList');

  $('#chatBack').on('click', () => C.close());
  $('#chatPeer').on('click', () => FK.settings.showChatInfo(FK.state.activeChat));
  $('#chatMenu').on('click', () => C.headMenu());
  $('#chatCall').on('click', '#chatCallJoin', () => {
    const gc = FK.gcall.of(FK.state.activeChat);
    if (gc) FK.gcall.enter(gc.chat_id, gc.video, gc.id);
  });
  $('#chatCallAudio').on('click', () => FK.call.start(FK.state.activeChat, false));
  $('#chatCallVideo').on('click', () => FK.call.start(FK.state.activeChat, true));

  let ticking = false;
  $('#messages').on('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; C.onScroll(); });
  });
  $('#toBottom').on('click', () => {
    const s = C.store(FK.state.activeChat);
    if (!s.atLatest) C.loadLatest().catch(FK.ui.error); else C.scrollBottom(true);
  });

  // Nachrichten: Antippen, lang drücken, wischen
  $list.on('click', '.m-img, .m-video', function () {
    const m = C.findMsg($(this).closest('.msg').data('id'));
    if (m && m.id) C.openMedia(m);
  });
  $list.on('click', '.m-progress .ring', function (e) {
    e.stopPropagation();
    const m = C.findMsg($(this).closest('.msg').data('id'));
    if (!m) return;
    if (m.failed) { C.removePending(m); if (m._retryFile) C.sendFile(m.chat_id, m._retryFile.file, m._retryFile.opts); else C.retry(m); }
    else if (m._handle && m._handle.cancel) m._handle.cancel();
  });
  $list.on('click', '.msg-fail', function () {
    const m = C.findMsg($(this).closest('.msg').data('id'));
    if (!m) return;
    if (m._retryFile) { C.removePending(m); C.sendFile(m.chat_id, m._retryFile.file, m._retryFile.opts); } else C.retry(m);
  });
  $list.on('click', '.msg-reply', function (e) { e.stopPropagation(); C.loadAround(+$(this).data('reply')).catch(FK.ui.error); });
  $list.on('click', '.react', function (e) {
    e.stopPropagation();
    const m = C.findMsg($(this).closest('.msg').data('id'));
    if (m) C.react(m, String($(this).data('e')));
  });
  $list.on('click', '.m-call', function () { FK.call.start(FK.state.activeChat, $(this).data('video') === 1); });
  FK.ui.longPress($list, '.msg', function () { C.msgMenu(C.findMsg($(this).data('id'))); });
  $list.on('dblclick', '.msg', function () { if (!FK.isTouch()) { const m = C.findMsg($(this).data('id')); if (m && m.id && m.type !== 'deleted') C.setContext('reply', m); } });

  // Nach rechts wischen = antworten
  let sw = null;
  $list.on('touchstart', '.msg', function (e) {
    const t = e.originalEvent.touches[0];
    sw = { el: this, x: t.clientX, y: t.clientY, dx: 0, on: false };
  });
  $list.on('touchmove', '.msg', function (e) {
    if (!sw) return;
    const t = e.originalEvent.touches[0];
    const dx = t.clientX - sw.x, dy = t.clientY - sw.y;
    if (!sw.on) {
      if (Math.abs(dy) > 12) { sw = null; return; }
      if (dx > 14 && Math.abs(dx) > Math.abs(dy) * 1.6) sw.on = true; else return;
    }
    sw.dx = Math.max(0, Math.min(72, dx - 14));
    $(sw.el).find('.msg-col').css({ transform: 'translateX(' + sw.dx + 'px)', transition: 'none' });
  });
  $list.on('touchend touchcancel', '.msg', function () {
    if (!sw) return;
    const s = sw; sw = null;
    $(s.el).find('.msg-col').css({ transform: '', transition: 'transform .18s' });
    if (s.on && s.dx > 52) {
      const m = C.findMsg($(s.el).data('id'));
      if (m && m.id && m.type !== 'deleted') { if (navigator.vibrate) navigator.vibrate(10); C.setContext('reply', m); }
    }
  });

  // Eingabe
  const $in = $('#msgInput');
  $in.on('input', function () { C.onInput(this); });
  $in.on('focus', () => { C.toggleEmoji(false); });
  $in.on('keydown', function (e) {
    const pref = FK.prefs.get('enterSends');
    const enterSends = pref === null ? !FK.isTouch() : pref;
    if (e.key === 'Enter' && !e.shiftKey && enterSends && !e.originalEvent.isComposing) { e.preventDefault(); C.sendText(); }
    if (e.key === 'Escape') C.setContext(null);
  });
  $in.on('paste', function (e) {
    const files = e.originalEvent.clipboardData && e.originalEvent.clipboardData.files;
    if (files && files.length) { e.preventDefault(); C.previewAndSend(files, false); }
  });
  $('#btnSend').on('click', function () {
    if ($(this).attr('data-mode') === 'send') C.sendText(); else C.startRecording();
  });
  $('#btnEmoji').on('click', () => C.toggleEmoji());
  $('#btnAttach').on('click', () => C.attachMenu());
  $('#composerContext').on('click', '#ctxClose', () => C.setContext(null));
  $('#recCancel').on('click', () => C.cancelRecording());
  $('#recSend').on('click', () => C.finishRecording());
  FK.on('recorder:max', () => C.finishRecording());

  $('#fileMedia, #fileCamera').on('change', function () { C.previewAndSend(this.files, false); });
  $('#fileAny').on('change', function () { C.previewAndSend(this.files, true); });

  // Dateien per Drag & Drop (PC)
  $('#chat').on('dragover', (e) => { e.preventDefault(); })
    .on('drop', (e) => {
      e.preventDefault();
      const files = e.originalEvent.dataTransfer && e.originalEvent.dataTransfer.files;
      if (files && files.length) C.previewAndSend(files, false);
    });

  // Suche im Chat
  $('#chatSearchInput').on('input', () => C.runSearch());
  $('#chatSearchClose').on('click', () => C.closeSearch());
  $('#chatSearchResults').on('click', '.row', function () {
    const id = +$(this).data('msg');
    C.closeSearch();
    C.loadAround(id).catch(FK.ui.error);
  });

  // Uhrzeiten wie „online“ regelmäßig auffrischen
  setInterval(() => { if (FK.state.activeChat) C.renderSub(); }, 30000);
});
