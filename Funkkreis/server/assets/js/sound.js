/* ==========================================================================
   Funkkreis – Töne
   Alle Töne werden direkt im Browser erzeugt (Web Audio); es werden keine
   Sounddateien benötigt.
   ========================================================================== */
FK.sound = {
  ctx: null,
  ringTimer: null,

  /** AudioContext anlegen bzw. aufwecken (Browser erlauben Ton erst nach einer Berührung). */
  wake() {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      // 'suspended' vor der ersten Berührung, 'interrupted' auf dem iPhone nach einem Wechsel der App
      if (this.ctx.state !== 'running') this.ctx.resume();
    } catch (e) { return null; }
    return this.ctx;
  },

  /** Einen einzelnen Ton spielen. */
  tone(freq, start, dur, opts) {
    const ctx = this.ctx;
    if (!ctx) return;
    opts = opts || {};
    const t0 = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    if (opts.to) osc.frequency.exponentialRampToValueAtTime(opts.to, t0 + dur);
    const vol = opts.vol || 0.16;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  },

  /**
   * Fertige Klänge:
   *   in       neue Nachricht            out      Nachricht gesendet
   *   pttIn    „düdüt“ – jemand funkt    pttGo    eigene Taste: jetzt sprechen
   *   pttEnd   Funkspruch zu Ende        busy     Kanal belegt / Fehler
   */
  play(name, force) {
    if (!force && !FK.prefs.get('sounds') && !/^ptt/.test(name)) return;
    if (!this.wake()) return;
    switch (name) {
      case 'in':
        this.tone(660, 0, 0.11, { vol: 0.12 });
        this.tone(990, 0.09, 0.16, { vol: 0.12 });
        break;
      case 'out':
        this.tone(520, 0, 0.07, { vol: 0.07, to: 780 });
        break;
      case 'pttIn':   // das Walkie-Talkie-„düdüt“
        this.tone(1180, 0, 0.09, { type: 'square', vol: 0.09 });
        this.tone(1560, 0.12, 0.13, { type: 'square', vol: 0.09 });
        break;
      case 'pttGo':
        this.tone(1320, 0, 0.07, { type: 'square', vol: 0.07 });
        break;
      case 'pttEnd':
        this.tone(1400, 0, 0.06, { type: 'square', vol: 0.07 });
        this.tone(1050, 0.07, 0.1, { type: 'square', vol: 0.07 });
        break;
      case 'busy':
        this.tone(300, 0, 0.14, { type: 'sawtooth', vol: 0.08 });
        this.tone(300, 0.2, 0.14, { type: 'sawtooth', vol: 0.08 });
        break;
      case 'callEnd':
        this.tone(480, 0, 0.16, { vol: 0.1 });
        this.tone(360, 0.18, 0.22, { vol: 0.1 });
        break;
    }
  },

  /** Klingelton (eingehend) bzw. Freizeichen (ausgehend) in Schleife. */
  ring(kind) {
    this.stopRing();
    if (!this.wake()) return;
    const once = () => {
      if (kind === 'incoming') {
        [0, 0.18, 0.36].forEach((t) => { this.tone(880, t, 0.14, { vol: 0.14 }); this.tone(1109, t + 0.07, 0.12, { vol: 0.1 }); });
        if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
      } else {
        this.tone(425, 0, 0.9, { vol: 0.06 });
      }
    };
    once();
    this.ringTimer = setInterval(once, kind === 'incoming' ? 2000 : 4000);
  },
  stopRing() {
    clearInterval(this.ringTimer);
    this.ringTimer = null;
    if (navigator.vibrate) { try { navigator.vibrate(0); } catch (e) { /* egal */ } }
  },
};

// Erste Berührung weckt den Ton auf
$(document).one('pointerdown keydown', () => FK.sound.wake());
