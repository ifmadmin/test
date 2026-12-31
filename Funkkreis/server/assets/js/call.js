/* ==========================================================================
   Funkkreis – Sprach- und Videoanrufe (WebRTC)

   Ablauf:  Anrufer  calls.invite  ->  beim Angerufenen klingelt es
            Angerufener  calls.accept  ->  Anrufer schickt sein „Angebot“ (SDP)
            beide tauschen Verbindungsdaten über calls.signal aus
            danach laufen Ton und Bild direkt zwischen den Geräten.
   ========================================================================== */
FK.call = {
  cur: null,     // { id, chatId, peerId, video, role, state, pc, local, remote, … }

  supported() {
    return !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  },

  /* ---------- Anrufen ------------------------------------------------------ */

  async start(chatId, video) {
    const chat = FK.state.chats[chatId];
    if (!chat || this.cur) return;
    if (chat.type === 'group') { FK.gcall.start(chatId, video); return; }      // Gruppen: siehe gcall.js
    if (FK.isSelfChat(chat)) { FK.ui.toast('Du kannst dich nicht selbst anrufen.'); return; }
    if (FK.gcall.cur) { FK.ui.toast('Du bist bereits in einem Gruppenanruf.'); return; }
    if (!this.supported()) { FK.ui.toast('Dieses Gerät unterstützt keine Anrufe (HTTPS erforderlich).', 'error'); return; }
    if (FK.funk.tx) FK.funk.release();
    FK.funk.stopRx();
    FK.player.stop();
    const c = this.cur = { chatId, peerId: FK.peer(chat).id, video: !!video, role: 'caller', state: 'outgoing', cands: [], signals: [], speaker: true };
    this.show();
    try {
      await this.openMedia(c);
      if (this.cur !== c) return;
      const r = await FK.api('calls.invite', { chat_id: chatId, video: c.video });
      if (this.cur !== c) { FK.api('calls.end', { call_id: r.call.id }).catch(() => {}); return; }
      c.id = r.call.id;
      FK.sound.ring('outgoing');
      c.ringTimeout = setTimeout(() => { if (this.cur === c && c.state === 'outgoing') { FK.ui.toast('Keine Antwort.'); this.hangup(); } }, 45000);
    } catch (e) {
      if (this.cur === c) this.cleanup();
      FK.ui.error(e);
    }
  },

  /* ---------- Eingehender Anruf ------------------------------------------- */

  onInvite(call) {
    if (!this.supported()) return;
    if (this.cur || FK.gcall.cur || FK.recorder.active) return;   // schon im Gespräch -> hier nicht klingeln
    FK.gcall.stopRing();
    if (Date.now() - call.at > 45000) return;
    if (FK.funk.tx) FK.funk.release();
    FK.funk.stopRx();
    FK.player.stop();
    this.cur = { id: call.id, chatId: call.chat_id, peerId: call.caller_id, video: !!call.video, role: 'callee', state: 'incoming', cands: [], signals: [], speaker: true };
    this.show();
    // In der Android-App klingelt im Hintergrund die Benachrichtigung des Systems
    if (!(FK.native && document.visibilityState !== 'visible')) FK.sound.ring('incoming');
  },

  /** App wurde sichtbar, während es klingelt (z. B. nach Tippen auf die Benachrichtigung). */
  onVisible() {
    if (this.cur && this.cur.state === 'incoming' && !FK.sound.ringTimer) FK.sound.ring('incoming');
  },

  async accept() {
    const c = this.cur;
    if (!c || c.state !== 'incoming') return;
    FK.sound.stopRing();
    c.state = 'connecting';
    this.show();
    try {
      await this.openMedia(c);
      if (this.cur !== c) return;
      this.createPeer(c);
      await FK.api('calls.accept', { call_id: c.id });
    } catch (e) {
      FK.ui.error(e);
      if (this.cur === c) this.hangup();
    }
  },

  /* ---------- Ereignisse vom Server --------------------------------------- */

  /** Die Gegenseite hat angenommen -> Verbindung aufbauen (nur Anrufer). */
  async onAccept(d) {
    const c = this.cur;
    if (!c || c.id !== d.call_id || c.role !== 'caller') return;
    clearTimeout(c.ringTimeout);
    FK.sound.stopRing();
    c.state = 'connecting';
    this.show();
    try {
      this.createPeer(c);
      const offer = await c.pc.createOffer();
      await c.pc.setLocalDescription(offer);
      this.signal(c, { sdp: { type: c.pc.localDescription.type, sdp: c.pc.localDescription.sdp } });
    } catch (e) {
      FK.ui.toast('Die Verbindung konnte nicht aufgebaut werden.', 'error');
      this.hangup();
    }
  },

  async onSignal(d) {
    const c = this.cur;
    if (!c || c.id !== d.call_id) return;
    if (!c.pc) { c.signals.push(d); return; }          // Verbindung noch nicht bereit -> merken
    const data = d.data || {};
    try {
      if (data.sdp) {
        await c.pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') {
          const answer = await c.pc.createAnswer();
          await c.pc.setLocalDescription(answer);
          this.signal(c, { sdp: { type: c.pc.localDescription.type, sdp: c.pc.localDescription.sdp } });
        }
        for (const cand of c.cands.splice(0)) await c.pc.addIceCandidate(cand).catch(() => {});
      } else if (data.candidate) {
        if (c.pc.remoteDescription) await c.pc.addIceCandidate(data.candidate).catch(() => {});
        else c.cands.push(data.candidate);
      } else if (data.camera !== undefined) {
        c.peerCamera = !!data.camera;
        this.show();
      }
    } catch (e) { console.warn('Signal', e); }
  },

  onEnd(d) {
    const c = this.cur;
    if (!c || c.id !== d.call_id) return;
    const byOther = d.by !== FK.state.me.id;
    if (byOther) {
      if (d.reason === 'declined') FK.ui.toast('Anruf abgelehnt.');
      else if (d.reason === 'missed' && c.role === 'caller') FK.ui.toast('Keine Antwort.');
    }
    this.cleanup();
    FK.sound.play('callEnd', true);
  },

  /** Auf einem anderen eigenen Gerät angenommen -> hier aufhören zu klingeln. */
  onTaken(d) {
    const c = this.cur;
    if (c && c.id === d.call_id && c.state === 'incoming' && d.session_id !== FK.state.sessionId) this.cleanup();
  },

  /* ---------- Verbindung --------------------------------------------------- */

  async openMedia(c) {
    try {
      c.local = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: c.video ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
    } catch (e) {
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      throw { error: 'media', message: denied ? 'Kein Zugriff auf Mikrofon' + (c.video ? '/Kamera' : '') + '. Bitte in den Einstellungen erlauben.' : 'Mikrofon' + (c.video ? ' oder Kamera' : '') + ' nicht gefunden.' };
    }
    c.camera = c.video;
    this.show();
  },

  createPeer(c) {
    const pc = c.pc = new RTCPeerConnection({ iceServers: FK.cfg.ice_servers || [] });
    c.local.getTracks().forEach((t) => pc.addTrack(t, c.local));
    pc.onicecandidate = (e) => { if (e.candidate) this.signal(c, { candidate: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      c.remote = e.streams[0] || new MediaStream([e.track]);
      this.show();
    };
    pc.onconnectionstatechange = () => {
      if (this.cur !== c) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(c.lostTimer);
        if (c.state !== 'active') {
          c.state = 'active';
          c.since = Date.now();
          c.clock = setInterval(() => $('.call-status').text(FK.fmtDuration(Date.now() - c.since)), 1000);
          c.alive = setInterval(() => FK.api('calls.alive', { call_id: c.id }).catch((err) => { if (err.status === 410) this.cleanup(); }), 20000);
          if (FK.native && FK.native.callActive) { try { FK.native.callActive(true); } catch (e) { /* ältere App */ } }
        }
        this.show();
      } else if (s === 'disconnected') {
        $('.call-status').text('Verbindung unterbrochen …');
        c.lostTimer = setTimeout(() => { if (this.cur === c && pc.connectionState !== 'connected') { FK.ui.toast('Verbindung verloren.', 'error'); this.hangup(); } }, 12000);
      } else if (s === 'failed') {
        FK.ui.toast('Keine direkte Verbindung möglich. Evtl. wird ein TURN-Server benötigt.', 'error');
        this.hangup();
      }
    };
    // Verbindungsdaten, die vor dem Aufbau eintrafen, jetzt verarbeiten
    const queued = c.signals.splice(0);
    queued.reduce((p, d) => p.then(() => this.onSignal(d)), Promise.resolve());
  },

  signal(c, data) {
    FK.api('calls.signal', { call_id: c.id, data }).catch(() => {});
  },

  /* ---------- Auflegen ----------------------------------------------------- */

  hangup() {
    const c = this.cur;
    if (!c) return;
    if (c.id) FK.api('calls.end', { call_id: c.id }).catch(() => {});
    this.cleanup();
    FK.sound.play('callEnd', true);
  },

  cleanup() {
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    FK.sound.stopRing();
    clearTimeout(c.ringTimeout);
    clearTimeout(c.lostTimer);
    clearInterval(c.clock);
    clearInterval(c.alive);
    if (c.pc) { try { c.pc.close(); } catch (e) { /* egal */ } }
    if (c.local) c.local.getTracks().forEach((t) => t.stop());
    if (FK.native && FK.native.callActive) { try { FK.native.callActive(false); } catch (e) { /* ältere App */ } }
    $('.call').remove();
  },

  /* ---------- Bedienelemente ---------------------------------------------- */

  toggleMute() {
    const c = this.cur;
    if (!c || !c.local) return;
    c.muted = !c.muted;
    c.local.getAudioTracks().forEach((t) => { t.enabled = !c.muted; });
    this.show();
  },

  toggleCamera() {
    const c = this.cur;
    if (!c || !c.local || !c.video) return;
    c.camera = !c.camera;
    c.local.getVideoTracks().forEach((t) => { t.enabled = c.camera; });
    if (c.id) this.signal(c, { camera: c.camera });
    this.show();
  },

  async switchCamera() {
    const c = this.cur;
    if (!c || !c.local || !c.video) return;
    c.facing = c.facing === 'environment' ? 'user' : 'environment';
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: c.facing } } });
      const track = s.getVideoTracks()[0];
      const old = c.local.getVideoTracks()[0];
      if (c.pc) {
        const sender = c.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
        if (sender) await sender.replaceTrack(track);
      }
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

  /* ---------- Anzeige ------------------------------------------------------ */

  show() {
    const c = this.cur;
    if (!c) return;
    let $el = $('.call');
    if (!$el.length) {
      $el = $('<div class="call"><video class="call-remote" autoplay playsinline></video><video class="call-local" autoplay playsinline muted></video>' +
        '<audio class="call-audio" autoplay></audio><div class="call-who"></div><div class="call-actions"></div></div>').appendTo('body');
      $el.on('click', '[data-x]', (e) => {
        const x = $(e.currentTarget).data('x');
        if (x === 'accept') this.accept();
        else if (x === 'hangup') this.hangup();
        else if (x === 'mute') this.toggleMute();
        else if (x === 'camera') this.toggleCamera();
        else if (x === 'switch') this.switchCamera();
        else if (x === 'speaker') this.toggleSpeaker();
      });
    }
    const peer = FK.user(c.peerId);
    const kind = c.video ? 'Videoanruf' : 'Sprachanruf';
    const status = {
      outgoing: c.id ? 'Es klingelt …' : 'Wird verbunden …',
      incoming: 'Eingehender ' + kind,
      connecting: 'Verbindung wird aufgebaut …',
      active: c.since ? FK.fmtDuration(Date.now() - c.since) : '',
    }[c.state];
    const showVideo = c.video && c.state === 'active' && c.peerCamera !== false;
    $el.attr('data-state', c.state === 'active' || c.state === 'connecting' ? c.state : 'ringing').toggleClass('has-video', !!showVideo);
    $el.find('.call-who').html(FK.avatar(peer, { dot: false }) + '<h3>' + FK.esc(peer.name) + '</h3><p class="call-status">' + FK.esc(status) + '</p>');

    const btn = (x, icon, title, cls) => '<button class="call-btn ' + (cls || '') + '" data-x="' + x + '" title="' + title + '">' + FK.icon(icon) + '</button>';
    let actions = '';
    if (c.state === 'incoming') {
      actions = btn('hangup', 'phone', 'Ablehnen', 'hangup') + btn('accept', c.video ? 'video' : 'phone', 'Annehmen', 'accept');
    } else {
      actions += btn('mute', c.muted ? 'mic-off' : 'mic', 'Mikrofon', c.muted ? 'is-off' : '');
      if (c.video) {
        actions += btn('camera', c.camera ? 'video' : 'video-off', 'Kamera', c.camera ? '' : 'is-off');
        if (FK.isTouch()) actions += btn('switch', 'switch-camera', 'Kamera wechseln');
      }
      if (FK.native && FK.native.setSpeaker) actions += btn('speaker', 'volume-2', 'Lautsprecher', c.speaker ? 'is-off' : '');
      actions += btn('hangup', 'phone', 'Auflegen', 'hangup');
    }
    $el.find('.call-actions').html(actions);

    const local = $el.find('.call-local')[0];
    const remote = $el.find('.call-remote')[0];
    const audio = $el.find('.call-audio')[0];
    if (c.local && c.video && local.srcObject !== c.local) local.srcObject = c.local;
    $(local).toggle(!!(c.video && c.camera && c.local));
    if (c.remote) {
      if (c.video) { if (remote.srcObject !== c.remote) remote.srcObject = c.remote; }
      else if (audio.srcObject !== c.remote) audio.srcObject = c.remote;
    }
  },
};
