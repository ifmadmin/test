/* ==========================================================================
   Funkkreis – linke Spalte: Chatliste, Kontakte, Reiter
   ========================================================================== */
FK.list = {
  filter: 'all',
  term: '',

  /* ---------- Reiter (Chats / Funk / Kontakte / Einstellungen) ------------ */
  showTab(name) {
    $('#tabbar .tab').removeClass('is-active').filter('[data-tab="' + name + '"]').addClass('is-active');
    $('.view').removeClass('is-active').filter('[data-view="' + name + '"]').addClass('is-active');
    this.tab = name;
    if (name === 'people') this.renderPeople();
    if (name === 'settings') FK.settings.render();
    FK.fire('tab', name);
  },

  /* ---------- Chatliste --------------------------------------------------- */

  /** Eine Zeile der Chatliste als HTML. */
  rowHtml(chat) {
    const st = FK.state;
    const last = chat.last;
    const title = FK.chatTitle(chat);
    let preview = '';
    const typing = FK.chat.typingText(chat.id, true);
    const live = st.live[chat.id];
    const gcall = st.gcalls[chat.id];
    if (gcall) {
      preview = '<span class="is-call">📞 ' + (gcall.video ? 'Videoanruf' : 'Anruf') + ' läuft · ' + gcall.participants.length + '</span>';
    } else if (live) {
      preview = '<span class="is-live">📻 ' + FK.esc(FK.firstName(live.userId)) + ' funkt …</span>';
    } else if (typing) {
      preview = '<span class="is-typing">' + FK.esc(typing) + '</span>';
    } else if (last) {
      const mine = last.sender_id === st.me.id;
      let prefix = '';
      if (last.type !== 'system' && last.type !== 'call') {
        if (mine) prefix = FK.ticksHtml(FK.msgStatus(last, chat));
        else if (chat.type === 'group') prefix = FK.esc(FK.firstName(last.sender_id)) + ': ';
      }
      preview = prefix + FK.esc(FK.previewText(last));
    } else if (chat.type === 'group') {
      preview = FK.esc(chat.members.length + ' Mitglieder');
    }
    const icons = (chat.pinned ? FK.icon('pin') : '') + (chat.muted ? FK.icon('bell-off') : '');
    const cls = 'row' + (chat.unread ? ' has-unread' : '') + (chat.muted ? ' is-muted' : '') + (st.activeChat === chat.id ? ' is-active' : '');
    return '<button class="' + cls + '" data-chat="' + chat.id + '">' + FK.avatar(chat) +
      '<span class="row-main">' +
        '<span class="row-top"><span class="row-title">' + FK.esc(title) + '</span>' +
          '<span class="row-time">' + FK.fmtListTime(last ? last.at : 0) + '</span></span>' +
        '<span class="row-bottom"><span class="row-preview">' + preview + '</span>' +
          (icons ? '<span class="row-icons">' + icons + '</span>' : '') +
          (chat.unread ? '<span class="badge">' + (chat.unread > 99 ? '99+' : chat.unread) + '</span>' : '') +
        '</span>' +
      '</span></button>';
  },

  /** Welche Chats zeigt die Liste gerade? */
  visibleChats() {
    const term = this.term.toLowerCase();
    return FK.sortedChats().filter((c) => {
      // Leere Einzelchats (noch nichts geschrieben) nicht anzeigen
      if (c.type === 'direct' && !c.last && FK.state.activeChat !== c.id) return false;
      if (term) return FK.chatTitle(c).toLowerCase().includes(term);
      if (this.filter === 'archived') return c.archived;
      if (c.archived) return false;
      if (this.filter === 'unread') return c.unread > 0;
      if (this.filter === 'groups') return c.type === 'group';
      return true;
    });
  },

  render() {
    const chats = this.visibleChats();
    const $list = $('#chatList');
    let html = chats.map((c) => this.rowHtml(c)).join('');
    if (!chats.length && !this.term) {
      const texts = {
        all: ['Noch keine Chats', 'Tippe oben auf das Plus, um jemanden anzuschreiben.'],
        unread: ['Alles gelesen', 'Es gibt keine ungelesenen Nachrichten.'],
        groups: ['Noch keine Gruppen', 'Unter „Kontakte“ kannst du eine Gruppe gründen.'],
        archived: ['Archiv ist leer', 'Archivierte Chats landen hier.'],
      }[this.filter];
      html = '<div class="empty">' + FK.icon('messages-square') + '<b>' + texts[0] + '</b>' + texts[1] + '</div>';
    }
    if (this.term) {
      html = (chats.length ? '<div class="list-label">Chats</div>' + html : '') + '<div id="searchHits"></div>';
    }
    $list.html(html);
    this.updateBadge();
  },

  /** Nur eine Zeile neu zeichnen (z. B. bei „schreibt …“). */
  refreshRow(chatId) {
    const chat = FK.state.chats[chatId];
    const $row = $('#chatList .row[data-chat="' + chatId + '"]');
    if (chat && $row.length) $row.replaceWith(this.rowHtml(chat));
  },

  updateBadge() {
    const n = FK.totalUnread();
    $('#tabBadge').prop('hidden', !n).text(n > 99 ? '99+' : n);
    document.title = (n ? '(' + n + ') ' : '') + (FK.cfg.name || document.body.dataset.appName);
    if (FK.native && FK.native.setUnread) { try { FK.native.setUnread(n); } catch (e) { /* ältere App */ } }
  },

  /** Nachrichtensuche unterhalb der Chat-Treffer. */
  searchMessages: FK.debounce(async function () {
    const term = FK.list.term;
    if (term.length < 2) return;
    try {
      const r = await FK.api('messages.search', { q: term });
      if (term !== FK.list.term) return;
      const html = r.messages.map((m) => {
        const chat = FK.state.chats[m.chat_id];
        if (!chat) return '';
        return '<button class="row" data-chat="' + chat.id + '" data-msg="' + m.id + '">' + FK.avatar(chat, { dot: false }) +
          '<span class="row-main"><span class="row-top"><span class="row-title">' + FK.esc(FK.chatTitle(chat)) + '</span>' +
          '<span class="row-time">' + FK.fmtListTime(m.at) + '</span></span>' +
          '<span class="row-bottom"><span class="row-preview">' + FK.esc(FK.firstName(m.sender_id)) + ': ' + FK.esc(FK.previewText(m)) + '</span></span></span></button>';
      }).join('');
      $('#searchHits').html(html ? '<div class="list-label">Nachrichten</div>' + html : '<div class="empty">' + FK.icon('search') + 'Keine Nachrichten gefunden</div>');
    } catch (e) { /* Suche ist nicht kritisch */ }
  }, 300),

  /** Menü bei langem Druck auf einen Chat. */
  rowMenu(chatId) {
    const chat = FK.state.chats[chatId];
    if (!chat) return;
    const flag = (data) => FK.api('chats.flags', $.extend({ chat_id: chatId }, data)).then((r) => FK.chat.upsertChat(r.chat)).catch(FK.ui.error);
    FK.ui.menu([
      { icon: chat.pinned ? 'pin-off' : 'pin', label: chat.pinned ? 'Nicht mehr anheften' : 'Oben anheften', action: () => flag({ pinned: !chat.pinned }) },
      { icon: chat.muted ? 'bell' : 'bell-off', label: chat.muted ? 'Stummschaltung aufheben' : 'Stumm schalten', action: () => flag({ muted: !chat.muted }) },
      { icon: chat.archived ? 'archive-restore' : 'archive', label: chat.archived ? 'Aus dem Archiv holen' : 'Archivieren', action: () => flag({ archived: !chat.archived }) },
      chat.unread ? { icon: 'check-check', label: 'Als gelesen markieren', action: () => FK.api('chats.read', { chat_id: chatId }).catch(FK.ui.error) } : null,
      { icon: 'eraser', label: 'Verlauf leeren', sub: 'Nur für dich', danger: true, action: () => FK.chat.clearChat(chatId) },
      chat.type === 'group' ? { icon: 'log-out', label: 'Gruppe verlassen', danger: true, action: () => FK.chat.leaveGroup(chatId) } : null,
    ], { title: FK.chatTitle(chat) });
  },

  /* ---------- Kontakte ---------------------------------------------------- */

  peopleTerm: '',
  renderPeople() {
    const me = FK.state.me;
    const term = this.peopleTerm.toLowerCase();
    const users = Object.values(FK.state.users)
      .filter((u) => u.active && u.id !== me.id && (!term || (u.name + ' ' + u.username).toLowerCase().includes(term)))
      .sort((a, b) => (FK.state.online.has(b.id) - FK.state.online.has(a.id)) || a.name.localeCompare(b.name, 'de'));
    const row = (u, self) => '<button class="row" data-user="' + u.id + '">' + FK.avatar(u, { dot: !self && FK.state.online.has(u.id) }) +
      '<span class="row-main"><span class="row-top"><span class="row-title">' + FK.esc(self ? 'Notizen (Ich)' : u.name) + '</span>' +
      (u.admin && !self ? '<span class="row-tag">Admin</span>' : '') + '</span>' +
      '<span class="row-bottom"><span class="row-preview">' + FK.esc(self ? 'Nachrichten an dich selbst' : (FK.state.online.has(u.id) ? 'online' : (u.about || '@' + u.username))) + '</span></span></span></button>';
    let html = '';
    if (!term) {
      html += '<button class="row" id="rowNewGroup"><span class="av av-c0">' + FK.icon('users-round') + '</span>' +
        '<span class="row-main"><span class="row-top"><span class="row-title">Neue Gruppe</span></span>' +
        '<span class="row-bottom"><span class="row-preview">Mehrere Kontakte in einem Chat</span></span></span></button>';
      html += row(me, true);
      html += '<div class="list-label">' + users.length + (users.length === 1 ? ' Kontakt' : ' Kontakte') + '</div>';
    }
    html += users.map((u) => row(u, false)).join('');
    if (!users.length) {
      html += '<div class="empty">' + FK.icon('users') + '<b>' + (term ? 'Niemand gefunden' : 'Noch niemand da') + '</b>' +
        (term ? '' : 'Gib den Einladungscode weiter, damit andere dem Kreis beitreten können.') + '</div>';
    }
    $('#peopleList').html(html);
  },

  /** Einzelchat mit einem Benutzer öffnen. */
  async openDirect(userId) {
    try {
      const r = await FK.api('chats.direct', { user_id: userId });
      FK.chat.upsertChat(r.chat, true);
      FK.chat.open(r.chat.id);
    } catch (e) { FK.ui.error(e); }
  },

  /** Dialog: neuen Chat beginnen. */
  async newChat() {
    const me = FK.state.me;
    const items = Object.values(FK.state.users).filter((u) => u.active && u.id !== me.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'))
      .map((u) => ({ id: u.id, avatar: FK.avatar(u, { dot: FK.state.online.has(u.id) }), title: u.name, sub: u.about || '@' + u.username }));
    const ids = await FK.ui.pick({ title: 'Neuer Chat', items, empty: 'Noch keine anderen Kontakte' });
    if (ids) this.openDirect(ids[0]);
  },

  /** Dialog: neue Gruppe gründen. */
  async newGroup() {
    const me = FK.state.me;
    const items = Object.values(FK.state.users).filter((u) => u.active && u.id !== me.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'de'))
      .map((u) => ({ id: u.id, avatar: FK.avatar(u, { dot: false }), title: u.name, sub: '@' + u.username }));
    const ids = await FK.ui.pick({ title: 'Mitglieder wählen', items, multi: true, okLabel: 'Weiter', empty: 'Noch keine anderen Kontakte' });
    if (!ids) return;
    const title = await FK.ui.prompt('Name der Gruppe', { placeholder: 'z. B. Team Lager', okLabel: 'Gruppe gründen', maxlength: 80 });
    if (!title) return;
    try {
      const r = await FK.api('chats.group', { title, members: ids });
      FK.chat.upsertChat(r.chat, true);
      FK.chat.open(r.chat.id);
    } catch (e) { FK.ui.error(e); }
  },
};

/* ---------- Bedienung ------------------------------------------------------ */
$(function () {
  $('#tabbar').on('click', '.tab', function () { FK.list.showTab($(this).data('tab')); });

  $('#chatList').on('click', '.row', function () {
    FK.chat.open(+$(this).data('chat'), +$(this).data('msg') || 0);
  });
  FK.ui.longPress($('#chatList'), '.row', function () { FK.list.rowMenu(+$(this).data('chat')); });

  $('#chatFilter').on('click', '.chip', function () {
    $('#chatFilter .chip').removeClass('is-active');
    FK.list.filter = $(this).addClass('is-active').data('filter');
    FK.list.render();
  });
  $('#chatSearch').on('input', function () {
    FK.list.term = this.value.trim();
    FK.list.render();
    FK.list.searchMessages();
  });

  $('#btnNewChat').on('click', () => FK.list.newChat());
  $('#btnNewGroup').on('click', () => FK.list.newGroup());
  $('#btnStarred').on('click', () => FK.chat.showStarred());

  $('#peopleSearch').on('input', function () { FK.list.peopleTerm = this.value.trim(); FK.list.renderPeople(); });
  $('#peopleList').on('click', '.row[data-user]', function () { FK.list.openDirect(+$(this).data('user')); });
  $('#peopleList').on('click', '#rowNewGroup', () => FK.list.newGroup());
  FK.ui.longPress($('#peopleList'), '.row[data-user]', function () { FK.settings.showUser(+$(this).data('user')); });
});
