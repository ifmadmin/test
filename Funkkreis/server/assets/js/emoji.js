/* ==========================================================================
   Funkkreis – Emoji-Auswahl
   Die Emoji-Liste (mit deutschen Suchbegriffen) wird erst beim ersten Öffnen
   aus assets/js/emoji-data.json geladen.
   ========================================================================== */
FK.emoji = {
  data: null,         // [{ key, name, icon, list: [[emoji, suchbegriffe], …] }]
  loading: null,
  QUICK: ['👍', '❤️', '😂', '😮', '😢', '🙏'],

  load() {
    if (this.data) return Promise.resolve(this.data);
    if (!this.loading) {
      this.loading = $.getJSON('assets/js/emoji-data.json').then((d) => { this.data = d; return d; });
    }
    return this.loading;
  },

  remember(emoji) {
    const list = [emoji].concat(FK.prefs.get('recentEmoji').filter((e) => e !== emoji)).slice(0, 32);
    FK.prefs.set('recentEmoji', list);
  },

  /**
   * Baut die Auswahl in $panel auf. onPick(emoji) wird bei jeder Auswahl gerufen.
   */
  async mount($panel, onPick) {
    $panel.html('<div class="emoji-top"><input type="search" placeholder="Emoji suchen" autocomplete="off"></div>' +
      '<div class="emoji-tabs"></div><div class="emoji-grid scroll"><div class="msg-loader"><span class="spinner"></span></div></div>');
    const $grid = $panel.find('.emoji-grid');
    const $tabs = $panel.find('.emoji-tabs');
    let data;
    try {
      data = await this.load();
    } catch (e) {
      $grid.html('<div class="emoji-label">Emojis konnten nicht geladen werden</div>');
      return;
    }
    const btn = (e) => '<button type="button" data-e="' + FK.esc(e) + '">' + FK.esc(e) + '</button>';

    const showGroup = (key) => {
      $tabs.find('button').removeClass('is-active').filter('[data-g="' + key + '"]').addClass('is-active');
      if (key === 'recent') {
        const recent = FK.prefs.get('recentEmoji');
        $grid.html('<div class="emoji-label">Zuletzt verwendet</div>' +
          (recent.length ? recent.map(btn).join('') : '<div class="emoji-label" style="text-transform:none;letter-spacing:0;font-weight:500">Noch keine – such dir oben eine Kategorie aus.</div>'));
      } else {
        const g = data.find((x) => x.key === key);
        $grid.html('<div class="emoji-label">' + FK.esc(g.name) + '</div>' + g.list.map((x) => btn(x[0])).join(''));
      }
      $grid.scrollTop(0);
    };

    $tabs.html('<button type="button" data-g="recent" title="Zuletzt verwendet">🕘</button>' +
      data.map((g) => '<button type="button" data-g="' + g.key + '" title="' + FK.esc(g.name) + '">' + g.icon + '</button>').join(''));
    showGroup(FK.prefs.get('recentEmoji').length ? 'recent' : 'smileys');

    $tabs.on('click', 'button', function () { $panel.find('input').val(''); showGroup($(this).data('g')); });
    $panel.find('input').on('input', FK.debounce(function () {
      const term = this.value.trim().toLowerCase();
      if (!term) { showGroup('smileys'); return; }
      const hits = [];
      for (const g of data) {
        for (const x of g.list) {
          if (x[1].includes(term)) { hits.push(x[0]); if (hits.length >= 120) break; }
        }
        if (hits.length >= 120) break;
      }
      $tabs.find('button').removeClass('is-active');
      $grid.html('<div class="emoji-label">' + (hits.length ? 'Treffer' : 'Nichts gefunden') + '</div>' + hits.map(btn).join(''));
    }, 150));
    $grid.on('click', 'button', function () {
      const e = $(this).data('e');
      FK.emoji.remember(e);
      onPick(e);
    });
  },

  /** Emoji-Auswahl als eigenes Blatt (für Reaktionen). Liefert das Emoji oder null. */
  pick() {
    return new Promise((resolve) => {
      let result = null;
      const sheet = FK.ui.sheet({
        title: 'Reaktion wählen', full: true, flush: true,
        html: '<div class="emoji-panel" style="height:100%;border:0"></div>',
        onClose: () => resolve(result),
      });
      this.mount(sheet.$body.find('.emoji-panel'), (e) => { result = e; sheet.close(); });
    });
  },
};
