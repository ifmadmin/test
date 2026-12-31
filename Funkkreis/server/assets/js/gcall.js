/* ==========================================================================
   Funkkreis – Gruppenanrufe (Sprache und Video)

   Jedes Gerät baut zu jedem anderen Teilnehmer eine eigene direkte Verbindung
   auf (WebRTC). Regel für den Aufbau: Wer neu dazukommt, ruft alle an, die
   schon da sind – so gibt es nie zwei gleichzeitige Verbindungsversuche.

   Ablauf:  gcalls.start / gcalls.join  ->  Liste der Anwesenden
            je Anwesendem: Angebot (SDP) über gcalls.signal, Antwort zurück
            gcalls.alive alle 20 s, gcalls.leave beim Auflegen
   ========================================================================== */
FK.gcall = {
  cur: null,      // der Anruf, an dem dieses Gerät teilnimmt
  ring: null,     // eingehender, noch nicht angenommener Gruppenanruf

  /* ---------- Welche Gruppen telefonieren gerade? -------------------------- */

  /** Laufender Anruf einer Gruppe (oder undefined). */
  of(chatId) { return FK.state.gcalls[chatId]; },

  /** Ereignis: Stand eines Gruppenanrufs hat sich geändert (gestartet, jemand kam/ging, beendet). */
  onState(d) {
    const chatId = d.call ? d.call.chat_id : d.chat_id;
    if (d.call) FK.state.gcalls[chatId] = d.call; else delete FK.state.gcalls[chatId];
    if (d.ended && this.ring && this.ring.call.id === d.call_id) this.stopRing();
    if (d.ended && this.cur && this.cur.id === d.call_id) this.cleanup();
    this.refresh(chatId);
  },

  refresh(chatId) {
    FK.list.refreshRow(chatId);
    if (FK.state.activeChat === chatId) FK.chat.renderSub();
    if (this.cur) this.show();
  },

  /* ---------- Starten und Beitreten ---------------------------------------- */

  /** Gruppenanruf starten – läuft in der Gruppe schon einer, wird ihm beigetreten. */
  start(chatId, video) {
    const running = this.of(chatId);
    return running ? this.enter(chatId, running.video, running.id) : this.enter(chatId, video, 0);
  },

  async enter(chatId, video, callId) {
    if (this.cur) { if (this.cur.chatId === chatId) this.restore(); return; }
    if (FK.call.cur) { FK.ui.toast('Du bist bereits in einem Gespräch.'); return; }
    if (!FK.call.supported()) { FK.ui.toast('Dieses Gerät unterstützt keine Anrufe (HTTPS erforderlich).', 'error'); return; }
    this.stopRing();
    if (FK.funk.tx) FK.funk.release();
    FK.funk.stopRx();
    FK.player.stop();
    const c = this.cur = { id: callId || 0, chatId, video: !!video, state: 'joining', peers: {}, muted: false, camera: !!video, speaker: true, since: 0 };
    this.show();
    try {
      c.local = await this.openMedia(c);
      if (this.cur !== c) { c.local.getTracks().forEach((t) => t.stop()); return; }
      const r = callId ? await FK.api('gcalls.join', { call_id: callId }) : await FK.api('gcalls.start', { chat_id: chatId, video: c.video });
      if (this.cur !== c) {
        FK.api('gcalls.leave', { call_id: r.call.id }).catch(() => {});
        c.local.getTracks().forEach((t) => t.stop());
        return;
      }
      c.id = r.call.id;
      if (!r.call.video) {
        // Der Anruf läuft nur mit Ton: eine evtl. schon geöffnete Kamera wieder schließen
        c.local.getVideoTracks().forEach((t) => { t.stop(); c.local.removeTrack(t); });
        c.camera = false;
      }
      c.video = r.call.video;
      c.state = 'active';
      c.since = Date.now();
      FK.state.gcalls[chatId] = r.call;
      r.others.forEach((uid) => this.makePeer(uid, true));
      c.clock = setInterval(() => this.tick(), 1000);
      c.alive = setInterval(() => this.keepAlive(), 20000);
      c.meter = setInterval(() => this.measure(), 700);
      if (FK.native && FK.native.callActive) { try { FK.native.callActive(true); } catch (e) { /* ältere App */ } }
      this.refresh(chatId);
    } catch (e) {
      if (this.cur === c) this.cleanup();
      FK.ui.error(e);
    }
  },

  /** Mikrofon (und bei Videoanrufen die Kamera) öffnen. Ohne Kamera geht es nur mit Ton weiter. */
  async openMedia(c) {
    const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (c.video) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio, video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 24 } } });
      } catch (e) {
        if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
          throw { error: 'media', message: 'Kein Zugriff auf Mikrofon/Kamera. Bitte in den Einstellungen erlauben.' };
        }
        c.camera = false;
        FK.ui.toast('Keine Kamera gefunden – du nimmst nur mit Ton teil.');
      }
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video: false });
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      throw { error: 'media', message: denied ? 'Kein Zugriff aufs Mikrofon. Bitte in den Einstellungen erlauben.' : 'Es wurde kein Mikrofon gefunden.' };
    }
  },

  /* ---------- Klingeln ------------------------------------------------------ */

  /** Jemand hat in einer meiner Gruppen einen Anruf gestartet. */
  onInvite(call) {
    FK.state.gcalls[call.chat_id] = call;
    this.refresh(call.chat_id);
    const chat = FK.state.chats[call.chat_id];
    if (!chat || chat.muted || !FK.call.supported()) return;             // stumme Gruppen klingeln nicht
    if (this.cur || this.ring || FK.call.cur || FK.recorder.active) return;
    if (Date.now() - call.at > 45000) return;
    if (FK.funk.tx) FK.funk.release();
    const $el = $('<div class="call gring" data-state="ringing"><div class="call-who"></div><div class="call-actions">' +
      '<button class="call-btn hangup" data-x="decline" title="Ablehnen">' + FK.icon('phone') + '</button>' +
      '<button class="call-btn accept" data-x="accept" title="Beitreten">' + FK.icon(call.video ? 'video' : 'phone') + '</button></div></div>');
    $el.find('.call-who').html(FK.avatar(chat, { dot: false }) + '<h3>' + FK.esc(FK.chatTitle(chat)) + '</h3><p>' +
      FK.esc(FK.user(call.caller_id).name) + ' startet einen ' + (call.video ? 'Gruppen-Videoanruf' : 'Gruppenanruf') + '</p>');
    $el.on('click', '[data-x="accept"]', () => this.enter(call.chat_id, call.video, call.id));
    $el.on('click', '[data-x="decline"]', () => this.decline());
    $el.appendTo('body');
    this.ring = { call, $el, timer: setTimeout(() => this.stopRing(), Math.max(3000, 45000 - (Date.now() - call.at))) };
    // In der Android-App klingelt im Hintergrund die Benachrichtigung des Systems
    if (!(FK.native && document.visibilityState !== 'visible')) FK.sound.ring('incoming');
  },

  onVisible() {
    if (this.ring && !FK.sound.ringTimer) FK.sound.ring('incoming');
  },

  stopRing() {
    if (!this.ring) return;
    clearTimeout(this.ring.timer);
    this.ring.$el.remove();
    this.ring = null;
    FK.sound.stopRing();
  },

  decline() {
    if (!this.ring) return;
    FK.api('gcalls.decline', { call_id: this.ring.call.id }).catch(() => {});
    this.stopRing();
  },

  /** Ereignis call_end mit group=true: Klingeln beenden; ist der Anruf zu Ende, auch die eigene Teilnahme. */
  onCallEnd(d) {
    if (this.ring && this.ring.call.id === d.call_id) this.stopRing();
    if (!d.only_ring && this.cur && this.cur.id === d.call_id) this.cleanup();
  },

  /** Auf einem anderen eigenen Gerät beigetreten -> hier nicht weiter klingeln. */
  onTaken(d) {
    if (this.ring && this.ring.call.id === d.call_id && d.session_id !== FK.state.sessionId) this.stopRing();
  },

  /* ---------- Verbindungen zu den anderen Teilnehmern ----------------------- */

  /** Verbindung zu einem Teilnehmer anlegen. initiator = ich mache das Angebot. */
  makePeer(uid, initiator) {
    const c = this.cur;
    if (c.peers[uid]) this.dropPeer(uid);
    const pc = new RTCPeerConnection({ iceServers: FK.cfg.ice_servers || [] });
    const p = c.peers[uid] = { uid, pc, initiator, cands: [], out: [], outTimer: null, stream: null, state: 'connecting', muted: false, camera: true, chain: Promise.resolve() };
    c.local.getTracks().forEach((t) => pc.addTrack(t, c.local));
    // Videoanruf, aber ich habe keine Kamera: trotzdem das Bild der anderen empfangen
    if (initiator && c.video && !c.local.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });

    pc.onicecandidate = (e) => {
      if (!e.candidate) return;
      p.out.push(e.candidate.toJSON());
      // Kandidaten kurz sammeln und gebündelt schicken (spart Anfragen)
      if (!p.outTimer) {
        p.outTimer = setTimeout(() => {
          p.outTimer = null;
          const list = p.out.splice(0);
          if (list.length && this.cur === c && c.peers[uid] === p) this.signal(uid, { candidates: list });
        }, 150);
      }
    };
    pc.ontrack = (e) => {
      if (e.streams[0]) p.stream = e.streams[0];
      else { p.stream = p.stream || new MediaStream(); p.stream.addTrack(e.track); }
      this.renderTiles();
    };
    pc.onconnectionstatechange = () => {
      if (this.cur !== c || c.peers[uid] !== p) return;
      p.state = pc.connectionState;
      if (p.state === 'connected') {
        this.tune();
        this.signal(uid, { status: { muted: c.muted, camera: c.camera } });
      } else if (p.state === 'failed' && p.initiator) {
        // Verbindung abgerissen: nach kurzer Pause neu aufbauen
        setTimeout(() => { if (this.cur === c && c.peers[uid] === p) this.makePeer(uid, true); }, 1500);
      }
      this.renderTiles();
    };
    this.renderTiles();
    if (initiator) {
      p.chain = p.chain.then(async () => {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.signal(uid, { sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
      }).catch((e) => console.warn('Angebot', e));
    }
    return p;
  },

  dropPeer(uid) {
    const c = this.cur;
    const p = c && c.peers[uid];
    if (!p) return;
    clearTimeout(p.outTimer);
    try { p.pc.close(); } catch (e) { /* egal */ }
    delete c.peers[uid];
  },

  signal(to, data) {
    const c = this.cur;
    if (c && c.id) FK.api('gcalls.signal', { call_id: c.id, to, data }).catch(() => {});
  },

  /** Ereignis: Verbindungsdaten oder Statusangaben eines anderen Teilnehmers. */
  onSignal(d) {
    const c = this.cur;
    if (!c || c.id !== d.call_id || c.state !== 'active') return;
    const data = d.data || {};
    if (data.status) {
      const sp = c.peers[d.from];
      if (sp) { sp.muted = !!data.status.muted; sp.camera = data.status.camera !== false; this.renderTiles(); }
      return;
    }
    // Ein Angebot bedeutet immer: neue Verbindung (Neuzugang oder Wiederaufbau)
    const p = data.sdp && data.sdp.type === 'offer' ? this.makePeer(d.from, false) : c.peers[d.from];
    if (!p) return;
    p.chain = p.chain.then(async () => {
      const pc = p.pc;
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.signal(d.from, { sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp } });
        }
        for (const cand of p.cands.splice(0)) await pc.addIceCandidate(cand).catch(() => {});
      } else if (data.candidates) {
        for (const cand of data.candidates) {
          if (pc.remoteDescription) await pc.addIceCandidate(cand).catch(() => {});
          else p.cands.push(cand);
        }
      }
    }).catch((e) => console.warn('Signal', e));
  },

  onJoin(d) {
    const c = this.cur;
    if (!c || c.id !== d.call_id) return;
    FK.sound.wake();
    FK.sound.tone(620, 0, 0.09, { vol: 0.08 });
    FK.sound.tone(880, 0.1, 0.12, { vol: 0.08 });
  },

  onLeave(d) {
    const c = this.cur;
    if (!c || c.id !== d.call_id) return;
    if (d.user_id === FK.state.me.id) {
      // Ich selbst – auf einem anderen Gerät beigetreten: hier endet die Teilnahme
      if (d.replaced_by && d.replaced_by !== FK.state.sessionId) {
        this.cleanup();
        FK.ui.toast('Du nimmst jetzt auf einem anderen Gerät am Anruf teil.');
      }
      return;
    }
    this.dropPeer(d.user_id);
    FK.sound.wake();
    FK.sound.tone(520, 0, 0.1, { vol: 0.07 });
    FK.sound.tone(390, 0.11, 0.14, { vol: 0.07 });
    this.tune();
    this.renderTiles();
  },

  /** Lebenszeichen senden und die Teilnehmerliste abgleichen. */
  async keepAlive() {
    const c = this.cur;
    if (!c || !c.id) return;
    try {
      const r = await FK.api('gcalls.alive', { call_id: c.id });
      if (this.cur !== c) return;
      const me = FK.state.me.id;
      Object.keys(c.peers).forEach((uid) => { if (!r.participants.includes(+uid)) this.dropPeer(+uid); });
      // Fehlt eine Verbindung, baut sie der Teilnehmer mit der höheren ID neu auf
      r.participants.forEach((uid) => { if (uid !== me && !c.peers[uid] && me > uid) this.makePeer(uid, true); });
      this.renderTiles();
    } catch (e) {
      if (e.status === 410 && this.cur === c) { this.cleanup(); FK.ui.toast('Der Gruppenanruf wurde beendet.'); }
    }
  },

  /** Bildqualität an die Teilnehmerzahl anpassen: je mehr Leute, desto sparsamer. */
  tune() {
    const c = this.cur;
    if (!c || !c.video) return;
    const n = Object.keys(c.peers).length;
    const max = n <= 1 ? 800000 : n === 2 ? 500000 : n === 3 ? 350000 : 220000;
    Object.values(c.peers).forEach((p) => {
      p.pc.getSenders().forEach((s) => {
        if (!s.track || s.track.kind !== 'video') return;
        try {
          const params = s.getParameters();
          if (!params.encodings || !params.encodings.length) params.encodings = [{}];
          params.encodings[0].maxBitrate = max;
          s.setParameters(params).catch(() => {});
        } catch (e) { /* Browser unterstützt die Begrenzung nicht */ }
      });
    });
  },

  /** Wer spricht gerade? Lautstärke der ankommenden Tonspuren abfragen. */
  measure() {
    const c = this.cur;
    if (!c || c.minimized) return;
    Object.values(c.peers).forEach((p) => {
      p.pc.getStats().then((stats) => {
        let level = 0;
        stats.forEach((s) => { if (s.type === 'inbound-rtp' && s.kind === 'audio' && typeof s.audioLevel === 'number') level = Math.max(level, s.audioLevel); });
        $('.gtile[data-user="' + p.uid + '"]').toggleClass('is-speaking', level > 0.03 && !p.muted);
      }).catch(() => {});
    });
  },

  /* ---------- Auflegen ------------------------------------------------------ */

  leave() {
    const c = this.cur;
    if (!c) return;
    if (c.id) FK.api('gcalls.leave', { call_id: c.id }).catch(() => {});
    this.cleanup();
    FK.sound.play('callEnd', true);
  },

  /** Beim Schließen der Seite: Abmeldung so senden, dass sie noch rausgeht. */
  leaveOnExit() {
    const c = this.cur;
    if (!c || !c.id) return;
    try {
      fetch('api/?a=gcalls.leave', { method: 'POST', keepalive: true, credentials: 'same-origin', body: JSON.stringify({ call_id: c.id }),
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }).catch(() => {});
    } catch (e) { /* der Server räumt nach 60 s selbst auf */ }
  },

  cleanup() {
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    clearInterval(c.clock);
    clearInterval(c.alive);
    clearInterval(c.meter);
    Object.values(c.peers).forEach((p) => { clearTimeout(p.outTimer); try { p.pc.close(); } catch (e) { /* egal */ } });
    if (c.local) c.local.getTracks().forEach((t) => t.stop());
    if (FK.native && FK.native.callActive) { try { FK.native.callActive(false); } catch (e) { /* ältere App */ } }
    $('.gcall, #gcallBar').remove();
    $('html').removeClass('has-callbar');
    this.refresh(c.chatId);
  },

  /* ---------- Bedienelemente ------------------------------------------------ */

  broadcastStatus() {
    const c = this.cur;
    if (c && c.id) this.signal(0, { status: { muted: c.muted, camera: c.camera } });
  },

  toggleMute() {
    const c = this.cur;
    if (!c || !c.local) return;
    c.muted = !c.muted;
    c.local.getAudioTracks().forEach((t) => { t.enabled = !c.muted; });
    this.broadcastStatus();
    this.show();
  },

  toggleCamera() {
    const c = this.cur;
    if (!c || !c.local || !c.local.getVideoTracks().length) return;
    c.camera = !c.camera;
    c.local.getVideoTracks().forEach((t) => { t.enabled = c.camera; });
    this.broadcastStatus();
    this.show();
  },

  async switchCamera() {
    const c = this.cur;
    if (!c || !c.local || !c.local.getVideoTracks().length) return;
    c.facing = c.facing === 'environment' ? 'user' : 'environment';
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: c.facing }, width: { ideal: 640 }, height: { ideal: 480 } } });
      const track = s.getVideoTracks()[0];
      const old = c.local.getVideoTracks()[0];
      await Promise.all(Object.values(c.peers).map((p) => {
        const sender = p.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
        return sender ? sender.replaceTrack(track) : null;
      }));
      if (old) { c.local.removeTrack(old); old.stop(); }
      c.local.addTrack(track);
      track.enabled = c.camera;
      this.show();
    } catch (e) { FK.ui.toast('Kamera konnte nicht gewechselt werden.', 'error'); }
  },

  toggleSpeaker() {
    const c = this.cur;
    if (!c) return;
    c.speaker = !c.speaker;
    if (FK.native && FK.native.setSpeaker) { try { FK.native.setSpeaker(c.speaker); } catch (e) { /* ältere App */ } }
    this.show();
  },

  /** Anruf verkleinern, um nebenbei zu chatten; der Ton läuft weiter. */
  minimize() {
    const c = this.cur;
    if (!c) return;
    c.minimized = true;
    this.show();
  },
  restore() {
    const c = this.cur;
    if (!c) return;
    c.minimized = false;
    this.show();
  },

  /* ---------- Anzeige -------------------------------------------------------- */

  statusText() {
    const c = this.cur;
    if (c.state === 'joining') return 'Verbinde …';
    const n = Object.keys(c.peers).length + 1;
    return (n === 1 ? 'Warte auf weitere Teilnehmer' : n + ' Teilnehmer') + ' · ' + FK.fmtDuration(Date.now() - c.since);
  },

  tick() {
    if (!this.cur) return;
    const text = this.statusText();
    $('.gcall-status, #gcallBar small').text(text);
  },

  show() {
    const c = this.cur;
    if (!c) return;
    const chat = FK.state.chats[c.chatId];
    let $el = $('.gcall');
    if (!$el.length) {
      $el = $('<div class="gcall"><div class="gcall-head"><button class="call-btn gcall-min" data-x="min" title="Verkleinern">' + FK.icon('chevron-down') + '</button>' +
        '<div class="gcall-title"><b></b><small class="gcall-status"></small></div></div>' +
        '<div class="gcall-grid"></div><div class="call-actions"></div></div>').appendTo('body');
      $el.on('click', '[data-x]', (e) => {
        const x = $(e.currentTarget).data('x');
        if (x === 'leave') this.leave();
        else if (x === 'mute') this.toggleMute();
        else if (x === 'camera') this.toggleCamera();
        else if (x === 'switch') this.switchCamera();
        else if (x === 'speaker') this.toggleSpeaker();
        else if (x === 'min') this.minimize();
      });
    }
    $el.toggleClass('is-min', !!c.minimized).toggleClass('is-video', !!c.video);
    $('html').toggleClass('has-callbar', !!c.minimized);
    $el.find('.gcall-title b').text(chat ? FK.chatTitle(chat) : 'Gruppenanruf');
    $el.find('.gcall-status').text(this.statusText());

    const btn = (x, icon, title, cls) => '<button class="call-btn ' + (cls || '') + '" data-x="' + x + '" title="' + title + '">' + FK.icon(icon) + '</button>';
    const hasCam = c.local && c.local.getVideoTracks().length > 0;
    let actions = btn('mute', c.muted ? 'mic-off' : 'mic', 'Mikrofon', c.muted ? 'is-off' : '');
    if (c.video && hasCam) {
      actions += btn('camera', c.camera ? 'video' : 'video-off', 'Kamera', c.camera ? '' : 'is-off');
      if (FK.isTouch()) actions += btn('switch', 'switch-camera', 'Kamera wechseln');
    }
    if (FK.native && FK.native.setSpeaker) actions += btn('speaker', 'volume-2', 'Lautsprecher', c.speaker ? 'is-off' : '');
    actions += btn('leave', 'phone', 'Auflegen', 'hangup');
    $el.find('.call-actions').html(actions);
    this.renderTiles();

    // Kleine Leiste, solange der Anruf verkleinert ist
    let $bar = $('#gcallBar');
    if (c.minimized) {
      if (!$bar.length) {
        $bar = $('<div id="gcallBar" class="gcall-bar"><span class="gcall-bar-ic">' + FK.icon('phone') + '</span>' +
          '<div class="live-banner-text"><b></b><small></small></div><button class="icon-btn" data-x="leave" title="Auflegen">' + FK.icon('phone-off') + '</button></div>').appendTo('body');
        $bar.on('click', (e) => { if ($(e.target).closest('[data-x="leave"]').length) this.leave(); else this.restore(); });
      }
      $bar.find('b').text(chat ? FK.chatTitle(chat) : 'Gruppenanruf');
      $bar.find('small').text(this.statusText());
    } else {
      $bar.remove();
    }
  },

  /** Kacheln der Teilnehmer aufbauen bzw. aktualisieren (Video-Elemente bleiben dabei erhalten). */
  renderTiles() {
    const c = this.cur;
    const $grid = $('.gcall-grid');
    if (!c || !$grid.length) return;
    const me = FK.state.me.id;
    // Die anderen zuerst, die eigene Kachel zuletzt
    const ids = Object.keys(c.peers).map(Number).concat([me]);
    $grid.children('.gtile').each(function () { if (!ids.includes(+this.dataset.user)) $(this).remove(); });
    ids.forEach((uid) => {
      const mine = uid === me;
      const p = mine ? null : c.peers[uid];
      const u = FK.user(uid);
      let $t = $grid.children('.gtile[data-user="' + uid + '"]');
      if (!$t.length) {
        $t = $('<div class="gtile" data-user="' + uid + '"><video autoplay playsinline' + (mine ? ' muted' : '') + '></video>' +
          '<div class="gtile-av"></div><div class="gtile-name"><span></span></div><div class="gtile-state"></div></div>').appendTo($grid);
        if (mine) $t.addClass('is-me').find('video').prop('muted', true);
      }
      const stream = mine ? c.local : p.stream;
      const video = $t.find('video')[0];
      if (stream && video.srcObject !== stream) {
        video.srcObject = stream;
        const pl = video.play();
        if (pl && pl.catch) pl.catch(() => {});
      }
      const camOn = mine ? c.camera : p.camera;
      const hasVideo = !!c.video && camOn && !!stream && stream.getVideoTracks().length > 0 && (mine || p.state === 'connected');
      $t.toggleClass('has-video', hasVideo).toggleClass('is-muted', mine ? c.muted : p.muted);
      $t.find('.gtile-av').html(FK.avatar(u, { dot: false }));
      $t.find('.gtile-name span').text(mine ? 'Du' : u.name);
      $t.find('.gtile-name').toggleClass('has-mic-off', mine ? c.muted : p.muted).find('.ic').remove();
      if (mine ? c.muted : p.muted) $t.find('.gtile-name').append(FK.icon('mic-off'));
      $t.find('.gtile-state').text(mine || p.state === 'connected' ? '' : (p.state === 'failed' || p.state === 'disconnected' ? 'Verbindung unterbrochen …' : 'verbindet …'));
      if (mine) $t.appendTo($grid);                   // eigene Kachel ans Ende
    });
    $grid.attr('data-count', ids.length);
  },
};

window.addEventListener('pagehide', () => FK.gcall.leaveOnExit());
