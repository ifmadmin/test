/* ==========================================================================
   Funkkreis – Funk (Walkie-Talkie)

   Senden:    Taste halten -> Mikrofon auf -> Ton geht in kleinen Stücken
              (alle 200 ms) an den Server -> Loslassen beendet den Funkspruch.
   Empfangen: Ereignis "ptt_start" -> "düdüt" -> die Tonstücke werden laufend
              abgeholt und sofort abgespielt (MediaSource). Dadurch hört man
              den Funkspruch live, mit etwa einer Sekunde Verzögerung.
   ========================================================================== */
FK.funk = {
  tx: null,           // eigener laufender Funkspruch
  rx: null,           // Funkspruch, der gerade abgespielt wird
  queue: [],          // weitere eingegangene Funksprüche (werden nacheinander gespielt)
  heard: new Set(),   // Datei-IDs, die schon live gehört wurden (keine zweite Benachrichtigung)
  channel: 0,         // im Funk-Reiter gewählter Chat
  logs: {},           // chatId -> letzte Funksprüche
  wakeLock: null,

  /* ---------- Senden ------------------------------------------------------ */

  /** Sprechtaste gedrückt. */
  async press(chatId) {
    if (this.tx) return;
    const chat = FK.state.chats[chatId];
    if (!chat) { FK.ui.toast('Bitte zuerst einen Kanal wählen.'); return; }
    if (FK.recorder.active || FK.call.cur) return;
    if (FK.gcall.cur) { FK.ui.toast('Während eines Gruppenanrufs ist der Funk aus.'); return; }
    const live = FK.state.live[chatId];
    if (live) {
      FK.sound.play('busy');
      FK.ui.toast(FK.user(live.userId).name + ' funkt gerade – bitte kurz warten.');
      return;
    }
    const tx = this.tx = { chatId, state: 'arming', released: false, pressedAt: Date.now(), queue: [], levels: [], sent: 0 };
    this.stopRx();                       // wer spricht, hört nicht (Wechselsprechen)
    FK.player.stop();
    this.render();
    try {
      tx.mic = await FK.media.openMic();
      if (tx.released) throw { error: 'released' };
      const mime = FK.media.audioMime();
      tx.rec = new MediaRecorder(tx.mic.stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
      // Das tatsächliche Format (z. B. "audio/mp4;codecs=mp4a.40.2" auf älteren iPhones) mitteilen,
      // damit die Zuhörer wissen, wie sie den Ton live abspielen können
      const r = await FK.api('ptt.start', { chat_id: chatId, mime: tx.rec.mimeType || mime });
      tx.fileId = r.file_id;
      if (tx.released) {
        FK.api('ptt.end', { file_id: tx.fileId, cancel: true }).catch(() => {});
        throw { error: 'released' };
      }
      tx.rec.ondataavailable = (e) => { if (e.data && e.data.size) { tx.queue.push(e.data); this.pump(tx); } };
      tx.rec.start(200);
      tx.startedAt = Date.now();
      tx.state = 'talking';
      FK.sound.play('pttGo');
      if (navigator.vibrate) navigator.vibrate(25);
      const maxMs = (r.max_seconds || 120) * 1000;
      tx.timer = setInterval(() => {
        const lv = tx.mic.level();
        tx.levels.push(lv);
        this.meter(lv, 'tx');
        const ms = Date.now() - tx.startedAt;
        $('#funkSub').text(FK.fmtDuration(ms) + ' · Loslassen zum Beenden');
        if (ms >= maxMs) this.release();
      }, 80);
      this.render();
    } catch (e) {
      if (tx.mic) tx.mic.close();
      this.tx = null;
      this.render();
      if (e && e.error === 'released') {
        if (Date.now() - tx.pressedAt < 600) FK.ui.toast('Gedrückt halten zum Sprechen.');
      } else if (e && e.error === 'busy') {
        FK.sound.play('busy');
        FK.ui.toast(e.message);
      } else {
        FK.ui.error(e);
      }
    }
  },

  /** Sprechtaste losgelassen. */
  release() {
    const tx = this.tx;
    if (!tx) return;
    if (tx.state === 'arming') { tx.released = true; return; }
    if (tx.state !== 'talking') return;
    tx.state = 'ending';
    clearInterval(tx.timer);
    const duration = Date.now() - tx.startedAt;
    tx.rec.onstop = async () => {
      tx.mic.close();
      await this.pump(tx);
      if (tx.queue.length) await this.pump(tx);
      try {
        await FK.api('ptt.end', { file_id: tx.fileId, duration, waveform: FK.media.waveform(tx.levels, 40), cancel: duration < 350 });
      } catch (e) { /* der Server räumt abgerissene Funksprüche selbst auf */ }
      this.tx = null;
      this.render();
    };
    try { tx.rec.stop(); } catch (e) { tx.mic.close(); this.tx = null; }
    FK.sound.play('pttEnd');
    this.meter(0, 'off');
    this.render();
  },

  /** Schickt die wartenden Tonstücke nacheinander an den Server. */
  pump(tx) {
    if (tx.pumping) return tx.pumping;
    tx.pumping = (async () => {
      while (tx.queue.length && !tx.dead) {
        const blob = new Blob(tx.queue.splice(0, tx.queue.length));
        let ok = false;
        for (let attempt = 0; attempt < 3 && !ok; attempt++) {
          try {
            const r = await FK.apiRaw('ptt.chunk&file_id=' + tx.fileId + '&offset=' + tx.sent, blob);
            tx.sent = r.size;
            ok = true;
          } catch (e) {
            if (e.error !== 'network') { tx.dead = true; break; }
            await new Promise((res) => setTimeout(res, 300));
          }
        }
        if (!ok) tx.dead = true;
      }
      tx.pumping = null;
    })();
    return tx.pumping;
  },

  /* ---------- Empfangen ---------------------------------------------------- */

  /** Soll ein Funkspruch aus diesem Chat automatisch abgespielt werden? */
  shouldPlay(chatId) {
    const chat = FK.state.chats[chatId];
    return !!chat && chat.ptt && FK.prefs.get('pttAuto') && !FK.call.cur && !FK.gcall.cur;
  },

  /** Ereignis: jemand hat die Sprechtaste gedrückt. */
  async onStart(d) {
    if (!FK.state.chats[d.chat_id]) {
      // Erster Kontakt über diesen Chat: Chat-Daten nachladen
      try { FK.chat.upsertChat((await FK.api('chats.get', { chat_id: d.chat_id })).chat); } catch (e) { return; }
    }
    FK.state.live[d.chat_id] = { userId: d.user_id, fileId: d.file_id };
    this.refreshLive(d.chat_id);
    if (!this.shouldPlay(d.chat_id) || this.tx) return;
    // In der Android-App im Hintergrund entscheidet die App, wer abspielt (sie oder der Hintergrunddienst)
    if (FK.native && FK.native.claimPtt && document.visibilityState !== 'visible') {
      try { if (!FK.native.claimPtt(String(d.file_id))) return; } catch (e) { /* ältere App-Version */ }
    }
    this.heard.add(d.file_id);        // wird live gehört -> später keine zweite Benachrichtigung
    this.queue.push({ fileId: d.file_id, chatId: d.chat_id, userId: d.user_id, mime: d.mime || 'audio/webm', codec: d.codec || '', ended: false });
    if (!this.rx) this.next();
  },

  /** Ereignis: Funkspruch beendet (oder verworfen). */
  onEnd(d) {
    const live = FK.state.live[d.chat_id];
    if (live && live.fileId === d.file_id) delete FK.state.live[d.chat_id];
    this.refreshLive(d.chat_id);
    const item = (this.rx && this.rx.fileId === d.file_id) ? this.rx : this.queue.find((q) => q.fileId === d.file_id);
    if (item) { item.ended = true; item.cancelled = !!d.cancelled; }
    if (d.cancelled) this.queue = this.queue.filter((q) => q.fileId !== d.file_id);
  },

  refreshLive(chatId) {
    FK.list.refreshRow(chatId);
    if (FK.state.activeChat === chatId) FK.chat.renderSub();
    $('#tabLive').prop('hidden', !Object.keys(FK.state.live).length);
    this.render();
  },

  async next() {
    const item = this.queue.shift();
    if (!item) { this.rx = null; this.render(); return; }
    this.rx = item;
    this.render();
    FK.sound.play('pttIn');
    if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
    await new Promise((res) => setTimeout(res, 280));       // das „düdüt“ ausklingen lassen
    try { await this.playStream(item); } catch (e) { /* weiter mit dem nächsten */ }
    if (item.gotAudio && !item.stopped) FK.sound.play('pttEnd');
    this.rx = null;
    this.meter(0, 'off');
    this.next();
  },

  /** Laufende Wiedergabe abbrechen (z. B. weil man selbst sprechen will). */
  stopRx() {
    this.queue = [];
    if (this.rx && this.rx.stop) this.rx.stop();
  },

  /**
   * Das eine Audio-Element, über das alle Funksprüche laufen. Auf dem iPhone darf
   * ein Element erst dann von selbst Ton abspielen, wenn es einmal durch einen
   * Fingertipp gestartet wurde – deshalb wird es wiederverwendet (siehe unlock).
   */
  audioEl() {
    if (!this.el) {
      this.el = new Audio();
      this.el.preload = 'auto';
      this.el.disableRemotePlayback = true;      // nötig für die Live-Wiedergabe auf dem iPhone
    }
    return this.el;
  },

  /** Schaltet das Audio-Element beim ersten Fingertipp frei (spielt kurz Stille). */
  unlock() {
    if (this.unlocked || this.rx) return;
    this.unlocked = true;
    const el = this.audioEl();
    try {
      // 50 ms Stille als WAV
      const n = 400, wav = new Uint8Array(44 + n), v = new DataView(wav.buffer);
      const put = (o, t) => { for (let i = 0; i < t.length; i++) wav[o + i] = t.charCodeAt(i); };
      put(0, 'RIFF'); v.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
      v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
      put(36, 'data'); v.setUint32(40, n, true); wav.fill(128, 44);
      const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      el.src = url;
      const p = el.play();
      const done = () => {
        // nur anhalten, wenn inzwischen kein echter Funkspruch über das Element läuft
        if (!this.rx) { try { el.pause(); } catch (e) { /* egal */ } }
        URL.revokeObjectURL(url);
      };
      if (p && p.then) p.then(done).catch(() => { this.unlocked = false; URL.revokeObjectURL(url); }); else done();
    } catch (e) { this.unlocked = false; }
  },

  /** Spielt einen eingehenden Funkspruch: wenn möglich live, sonst direkt nach seinem Ende. */
  playStream(item) {
    return new Promise((resolve) => {
      const audio = this.audioEl();
      // iPhones bieten statt MediaSource die Variante ManagedMediaSource an
      const Source = window.ManagedMediaSource || window.MediaSource;
      // Format des Senders: WebM/Opus (Android, PC, neuere iPhones) oder MP4 (ältere iPhones: AAC).
      // Ist der Codec nicht gemeldet, werden die üblichen der Reihe nach probiert.
      const container = /mp4/.test(item.mime) ? 'audio/mp4' : (/webm/.test(item.mime) ? 'audio/webm' : '');
      const codecs = item.codec ? [item.codec] : (container === 'audio/mp4' ? ['mp4a.40.2', 'opus'] : ['opus']);
      const types = !container || !Source ? [] : codecs.map((c) => container + ';codecs=' + c).filter((t) => {
        try { return Source.isTypeSupported(t); } catch (e) { return false; }
      });
      let done = false, url = null, catchUp = null, guard = null, wait = null, attempt = 0;

      const dropSource = () => {
        if (url) { URL.revokeObjectURL(url); url = null; }
      };
      const finish = () => {
        if (done) return;
        done = true;
        clearInterval(catchUp);
        clearInterval(wait);
        clearTimeout(guard);
        audio.onended = audio.onerror = null;
        try { audio.pause(); } catch (e) { /* egal */ }
        dropSource();
        resolve();
      };
      item.stop = () => { item.stopped = true; finish(); };
      const startPlay = () => {
        if (done || !audio.paused) return;
        const p = audio.play();
        if (p && p.then) {
          p.then(() => { item.blocked = false; this.render(); })
            .catch(() => { if (!done && audio.paused) { item.blocked = true; this.render(); } });   // Browser verlangt erst eine Berührung
        }
      };
      item.resume = startPlay;
      audio.playbackRate = 1;
      audio.onended = finish;

      /** Ersatzweg: warten, bis der Funkspruch zu Ende ist, dann die fertige Aufnahme abspielen. */
      const playWhenDone = () => {
        attempt++;                                   // laufende Live-Versuche beenden
        clearInterval(catchUp);
        audio.onerror = null;
        dropSource();
        try { audio.removeAttribute('src'); audio.load(); } catch (e) { /* egal */ }
        wait = setInterval(() => {
          if (done) { clearInterval(wait); return; }
          if (item.cancelled) { finish(); return; }
          if (item.ended) {
            clearInterval(wait);
            audio.onerror = finish;
            audio.src = FK.fileUrl(item.fileId);
            item.gotAudio = true;
            startPlay();
          }
        }, 250);
        guard = setTimeout(finish, 200000);
      };

      /** Live-Wiedergabe mit dem n-ten in Frage kommenden Format versuchen. */
      const tryLive = (n) => {
        if (done) return;
        if (n >= types.length) { playWhenDone(); return; }
        const mine = ++attempt;
        const type = types[n];
        const ms = new Source();
        dropSource();
        url = URL.createObjectURL(ms);
        audio.onerror = () => { if (item.gotAudio) finish(); };
        audio.src = url;
        ms.addEventListener('sourceopen', async () => {
          let sb;
          try { sb = ms.addSourceBuffer(type); sb.mode = 'sequence'; } catch (e) { tryLive(n + 1); return; }
          const append = (buf) => new Promise((res, rej) => {
            const ok = () => { sb.removeEventListener('error', bad); res(); };
            const bad = () => { sb.removeEventListener('updateend', ok); rej(new Error('append')); };
            sb.addEventListener('updateend', ok, { once: true });
            sb.addEventListener('error', bad, { once: true });
            try { sb.appendBuffer(buf); } catch (e) { sb.removeEventListener('updateend', ok); sb.removeEventListener('error', bad); rej(e); }
          });
          let offset = 0, errors = 0;
          while (!done && attempt === mine) {
            let buf = null, ended = false;
            try {
              const res = await fetch('api/?a=ptt.stream&file_id=' + item.fileId + '&offset=' + offset, { credentials: 'same-origin', cache: 'no-store' });
              if (!res.ok) break;
              buf = await res.arrayBuffer();
              ended = res.headers.get('X-Ptt-Ended') === '1';
              errors = 0;
            } catch (e) {
              if (++errors > 3) break;
              await new Promise((r2) => setTimeout(r2, 400));
              continue;
            }
            if (done || attempt !== mine) return;
            if (buf.byteLength) {
              offset += buf.byteLength;
              try {
                await append(buf);
              } catch (e) {
                if (done || attempt !== mine) return;
                // Passt das Format nicht, das nächste probieren (bzw. nach dem Ende abspielen)
                if (!item.gotAudio) { tryLive(n + 1); return; }
                break;
              }
              if (done || attempt !== mine) return;
              item.gotAudio = true;
              startPlay();
            }
            if (ended) break;
          }
          if (done || attempt !== mine) return;
          try { if (ms.readyState === 'open') ms.endOfStream(); } catch (e) { /* schon beendet */ }
          if (!item.gotAudio) { finish(); return; }
          // Sicherheitsnetz, falls "ended" ausbleibt
          let left = 0;
          try { const b = audio.buffered; left = b.length ? b.end(b.length - 1) - audio.currentTime : 0; } catch (e) { /* egal */ }
          guard = setTimeout(finish, (item.blocked ? 20 : left / (audio.playbackRate || 1) + 1.2) * 1000);
        }, { once: true });
      };

      // Verzögerung klein halten: liegt zu viel im Puffer, etwas schneller abspielen
      catchUp = setInterval(() => {
        try {
          const b = audio.buffered;
          if (b.length) {
            const lag = b.end(b.length - 1) - audio.currentTime;
            audio.playbackRate = lag > 1.6 ? 1.25 : (lag > 0.8 ? 1.08 : 1);
          }
        } catch (e) { /* egal */ }
        if (!audio.paused) this.meter(0.25 + Math.random() * 0.6, 'rx');
      }, 140);

      tryLive(0);
    });
  },

  /* ---------- Anzeige ------------------------------------------------------ */

  /** Pegelanzeige im Funk-Reiter. mode: tx | rx | off */
  meter(level, mode) {
    const $m = $('#funkMeter');
    if (!$m.length) return;
    $m.toggleClass('is-on', mode === 'tx').toggleClass('is-rx', mode === 'rx');
    const bars = $m[0].children;
    const mid = (bars.length - 1) / 2;
    for (let i = 0; i < bars.length; i++) {
      const shape = 1 - Math.abs(i - mid) / (mid + 1);           // in der Mitte höher
      const h = mode === 'off' ? 4 : 4 + level * 30 * (0.35 + shape * 0.65) * (0.7 + Math.random() * 0.5);
      bars[i].style.height = h.toFixed(1) + 'px';
    }
  },

  render() {
    const st = FK.state;
    const chat = st.chats[this.channel];
    const tx = this.tx, rx = this.rx;
    const $stage = $('#funkStage');

    $('#funkChannelName').text(chat ? FK.chatTitle(chat) : 'Kanal wählen');
    $('#funkChannelAv').html(chat ? FK.avatar(chat, { dot: false }) : '');
    $('#funkListen').prop('hidden', !chat).toggleClass('is-on', !!chat && chat.ptt)
      .html(FK.icon(chat && chat.ptt ? 'volume-2' : 'volume-x'))
      .attr('title', chat && chat.ptt ? 'Mithören ist an' : 'Mithören ist aus');

    let state = 'idle', title = 'Halten zum Sprechen', sub = chat ? this.channelSub(chat) : 'Wähle oben einen Chat oder eine Gruppe.';
    const live = chat ? st.live[chat.id] : null;
    if (!chat) { state = 'disabled'; title = 'Kein Kanal gewählt'; }
    if (tx && tx.state === 'arming') { state = 'arming'; title = 'Verbinde …'; sub = 'Mikrofon wird geöffnet'; }
    else if (tx && tx.state === 'talking') { state = 'talking'; title = 'Du sprichst'; sub = 'Loslassen zum Beenden'; }
    else if (tx) { state = 'arming'; title = 'Wird gesendet …'; sub = ''; }
    else if (rx) {
      state = 'receiving';
      const rc = st.chats[rx.chatId];
      title = FK.user(rx.userId).name + ' spricht';
      sub = rx.blocked ? 'Tippe hier, um mitzuhören' : (rc && rc.type === 'group' ? 'in „' + FK.chatTitle(rc) + '“' : 'Funkspruch an dich');
      $('#funkSpeakerAv').html(FK.avatar(FK.user(rx.userId), { dot: false }));
    } else if (live) {
      title = FK.user(live.userId).name + ' funkt …';
      sub = chat.ptt ? 'Kanal belegt' : 'Mithören ist für diesen Kanal aus';
    }
    $stage.attr('data-state', state);
    $('#funkStatus').text(title);
    if (!(tx && tx.state === 'talking')) $('#funkSub').text(sub);

    // Sprechtaste in der Eingabezeile des Chats
    $('#btnPtt').toggleClass('is-live', !!tx && tx.chatId === st.activeChat);

    // Schwebender Hinweis, wenn man gerade nicht im Funk-Reiter ist
    const $banner = $('#liveBanner');
    const showBanner = rx && !(FK.list.tab === 'funk' && !$('#shell').hasClass('chat-open'));
    if (showBanner) {
      const rc = st.chats[rx.chatId];
      $banner.html(FK.avatar(FK.user(rx.userId), { dot: false }) +
        '<div class="live-banner-text"><b>' + FK.esc(FK.user(rx.userId).name) + ' funkt</b><small>' +
        FK.esc(rx.blocked ? 'Tippen zum Mithören' : (rc && rc.type === 'group' ? FK.chatTitle(rc) : 'Funkspruch an dich')) + '</small></div>' +
        '<span class="live-eq"><i></i><i></i><i></i><i></i></span>' +
        '<button class="icon-btn" data-x="stop" title="Nicht mithören">' + FK.icon('volume-x') + '</button>').prop('hidden', false);
    } else {
      $banner.prop('hidden', true).empty();
    }
  },

  channelSub(chat) {
    if (chat.type === 'group') {
      const on = chat.members.filter((m) => m.id !== FK.state.me.id && FK.state.online.has(m.id)).length;
      return chat.members.length + ' Mitglieder · ' + on + ' online';
    }
    if (FK.isSelfChat(chat)) return 'Sprachnotiz an dich selbst';
    return FK.state.online.has(FK.peer(chat).id) ? 'online' : 'gerade nicht online – hört es später';
  },

  /* ---------- Kanalwahl & Verlauf ----------------------------------------- */

  setChannel(chatId) {
    this.channel = chatId;
    FK.prefs.set('funkChat', chatId);
    this.render();
    this.loadLog();
  },

  /** Beim Start bzw. wenn sich die Chats ändern: gültigen Kanal sicherstellen. */
  ensureChannel() {
    if (FK.state.chats[this.channel]) return;
    const saved = FK.prefs.get('funkChat');
    if (FK.state.chats[saved]) { this.channel = saved; return; }
    const sorted = FK.sortedChats();
    const first = sorted.find((c) => c.type === 'group') || sorted.find((c) => c.last);
    this.channel = first ? first.id : 0;
  },

  async pickChannel() {
    const items = FK.sortedChats().filter((c) => c.type === 'group' || c.last)
      .sort((a, b) => (b.type === 'group') - (a.type === 'group'))
      .map((c) => ({ id: c.id, avatar: FK.avatar(c), title: FK.chatTitle(c), sub: this.channelSub(c) }));
    const ids = await FK.ui.pick({ title: 'Kanal wählen', items, empty: 'Noch keine Chats – schreibe zuerst jemanden an.' });
    if (ids) this.setChannel(ids[0]);
  },

  async loadLog() {
    const chatId = this.channel;
    if (!chatId) { $('#funkLog').html('<div class="funk-empty">Noch kein Kanal gewählt</div>'); return; }
    if (!this.logs[chatId]) {
      try {
        const r = await FK.api('messages.list', { chat_id: chatId, limit: 80 });
        this.logs[chatId] = r.messages.map(FK.normMsg).filter((m) => m.type === 'ptt' && m.file).slice(-6);
      } catch (e) { this.logs[chatId] = []; }
    }
    if (chatId === this.channel) this.renderLog();
  },

  renderLog() {
    const list = (this.logs[this.channel] || []).slice().reverse();
    $('#funkLog').html(list.length ? list.map((m) =>
      '<div class="funk-item">' + FK.avatar(FK.user(m.sender_id), { dot: false }) +
      '<div class="funk-item-text"><b>' + FK.esc(m.sender_id === FK.state.me.id ? 'Du' : FK.user(m.sender_id).name) + '</b>' +
      '<small>' + FK.esc(FK.fmtDay(m.at)) + ', ' + FK.fmtTime(m.at) + '</small></div>' +
      FK.player.html(m.file, m.meta) + '</div>').join('')
      : '<div class="funk-empty">Hier erscheinen die letzten Funksprüche dieses Kanals.</div>');
  },

  /** Den Funk-Reiter für einen bestimmten Chat öffnen. */
  async openFor(chatId) {
    this.setChannel(chatId);
    if (!FK.isWide() && FK.state.activeChat) await FK.chat.close();
    FK.list.showTab('funk');
  },

  /* ---------- Bildschirm anlassen, solange der Funk-Reiter offen ist ------- */
  async updateWakeLock() {
    const want = FK.list.tab === 'funk' && FK.prefs.get('wakeLock') && document.visibilityState === 'visible';
    try {
      if (want && !this.wakeLock && navigator.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
      } else if (!want && this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch (e) { /* nicht unterstützt oder nicht erlaubt */ }
    if (FK.native && FK.native.keepScreenOn) { try { FK.native.keepScreenOn(!!want); } catch (e) { /* ältere App */ } }
  },
};

/* ---------- Bedienung ------------------------------------------------------ */
$(function () {
  const F = FK.funk;
  // Audio-Element für eingehende Funksprüche bei der ersten Berührung freischalten (iPhone)
  $(document).on('pointerdown keydown', () => F.unlock());

  /** Verdrahtet eine Sprechtaste: halten = sprechen. chatIdFn liefert den Ziel-Chat. */
  const bindTalk = ($btn, chatIdFn) => {
    $btn.on('pointerdown', function (e) {
      if (e.button) return;
      e.preventDefault();
      try { this.setPointerCapture(e.pointerId); } catch (err) { /* nicht kritisch */ }
      FK.sound.wake();
      const chatId = chatIdFn();
      if (chatId !== -1) F.press(chatId);
    });
    $btn.on('pointerup pointercancel lostpointercapture', () => F.release());
    $btn.on('contextmenu', (e) => e.preventDefault());
  };

  bindTalk($('#funkBtn'), () => {
    if (F.rx && F.rx.blocked && F.rx.resume) { F.rx.resume(); return -1; }
    return F.channel;
  });
  bindTalk($('#btnPtt'), () => FK.state.activeChat);

  $('#funkChannel').on('click', () => F.pickChannel());
  $('#funkListen').on('click', () => {
    const chat = FK.state.chats[F.channel];
    if (!chat) return;
    FK.api('chats.flags', { chat_id: chat.id, ptt: !chat.ptt }).then((r) => {
      FK.chat.upsertChat(r.chat);
      FK.ui.toast(r.chat.ptt ? 'Mithören an: Funksprüche werden automatisch abgespielt.' : 'Mithören aus für diesen Kanal.');
    }).catch(FK.ui.error);
  });

  $('#liveBanner').on('click', function (e) {
    if (!F.rx) return;
    if ($(e.target).closest('[data-x="stop"]').length) { F.stopRx(); return; }
    if (F.rx.blocked && F.rx.resume) { F.rx.resume(); return; }
    F.openFor(F.rx.chatId);
  });

  // Leertaste als Sprechtaste am PC (nur im Funk-Reiter, nicht beim Tippen)
  let spaceDown = false;
  $(document).on('keydown', (e) => {
    if (e.code !== 'Space' || spaceDown || FK.list.tab !== 'funk' || $('#layers').children().length) return;
    if (/INPUT|TEXTAREA/.test(document.activeElement.tagName) || (FK.isWide() ? false : FK.state.activeChat)) return;
    e.preventDefault();
    spaceDown = true;
    F.press(F.channel);
  });
  $(document).on('keyup', (e) => { if (e.code === 'Space' && spaceDown) { spaceDown = false; F.release(); } });
  $(window).on('blur', () => { if (F.tx) F.release(); });

  FK.on('tab', () => { F.render(); F.updateWakeLock(); if (FK.list.tab === 'funk') F.loadLog(); });
  FK.on('chats', () => { F.ensureChannel(); F.render(); });
  FK.on('chat:open', () => F.render());
  FK.on('chat:close', () => F.render());
  FK.on('message', (m) => {
    if (m.type !== 'ptt' || !m.file) return;
    const log = F.logs[m.chat_id];
    if (log && !log.some((x) => x.id === m.id)) { log.push(m); if (log.length > 6) log.shift(); }
    if (m.chat_id === F.channel) F.renderLog();
  });
  document.addEventListener('visibilitychange', () => F.updateWakeLock());
});
