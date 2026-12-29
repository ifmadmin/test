/* ==========================================================================
   Funkkreis – Medien: Bilder verkleinern, Hochladen, Mikrofon, Sprachaufnahme,
   Audio-Wiedergabe, Bildbetrachter
   ========================================================================== */
FK.media = {};

/* ---------- Bilder --------------------------------------------------------- */

FK.media.loadImage = function (blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Bild konnte nicht gelesen werden')); };
    img.src = url;
  });
};

/** Zeichnet eine Bildquelle verkleinert auf eine Leinwand und liefert ein JPEG. opts: { max, quality, square } */
FK.media.toJpeg = function (source, sw, sh, opts) {
  return new Promise((resolve) => {
    const max = opts.max || 2000;
    let sx = 0, sy = 0, w = sw, h = sh;
    if (opts.square) {                 // mittig quadratisch zuschneiden (Profilbilder)
      const side = Math.min(sw, sh);
      sx = (sw - side) / 2; sy = (sh - side) / 2; w = h = side;
    }
    const scale = Math.min(1, max / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(source, sx, sy, w, h, 0, 0, cw, ch);
    canvas.toBlob((blob) => resolve({ blob, w: cw, h: ch }), 'image/jpeg', opts.quality || 0.85);
  });
};

/** Standbild und Maße eines Videos ermitteln. */
FK.media.videoInfo = function (file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    let done = false;
    const finish = (info) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      v.removeAttribute('src'); v.load();
      URL.revokeObjectURL(url);
      resolve(info);
    };
    const timer = setTimeout(() => finish({ w: v.videoWidth || 0, h: v.videoHeight || 0, duration: isFinite(v.duration) ? Math.round(v.duration * 1000) : 0, thumb: null }), 7000);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onloadeddata = () => { try { v.currentTime = Math.min(0.6, (v.duration || 1) / 3); } catch (e) { finish({ w: 0, h: 0, duration: 0, thumb: null }); } };
    v.onseeked = async () => {
      const info = { w: v.videoWidth, h: v.videoHeight, duration: isFinite(v.duration) ? Math.round(v.duration * 1000) : 0, thumb: null };
      try {
        if (v.videoWidth) info.thumb = (await FK.media.toJpeg(v, v.videoWidth, v.videoHeight, { max: 640, quality: 0.72 })).blob;
      } catch (e) { /* kein Vorschaubild */ }
      finish(info);
    };
    v.onerror = () => finish({ w: 0, h: 0, duration: 0, thumb: null });
    v.src = url;
  });
};

/**
 * Bereitet eine gewählte Datei zum Senden vor: Fotos werden verkleinert,
 * für Fotos und Videos wird ein Vorschaubild erzeugt.
 * Liefert { blob, name, kind, thumb, w, h, duration }.
 */
FK.media.prepare = async function (file, opts) {
  opts = opts || {};
  const out = { blob: file, name: file.name || 'Datei', kind: 'file', thumb: null, w: 0, h: 0, duration: 0 };
  const type = file.type || '';
  try {
    if (/^image\/(jpeg|png|webp|gif|bmp|heic|heif)/.test(type) && !opts.asFile) {
      const img = await FK.media.loadImage(file);
      out.kind = 'image';
      out.w = img.naturalWidth; out.h = img.naturalHeight;
      const big = Math.max(out.w, out.h) > 2560 || file.size > 1.6 * 1024 * 1024;
      if (type !== 'image/gif' && (big || !/jpeg|png|webp/.test(type))) {
        const r = await FK.media.toJpeg(img, out.w, out.h, { max: 2560, quality: 0.86 });
        out.blob = r.blob; out.w = r.w; out.h = r.h;
        out.name = out.name.replace(/\.[^.]+$/, '') + '.jpg';
      }
      out.thumb = (await FK.media.toJpeg(img, img.naturalWidth, img.naturalHeight, { max: 640, quality: 0.74 })).blob;
    } else if (/^video\//.test(type) && !opts.asFile) {
      const info = await FK.media.videoInfo(file);
      out.kind = 'video';
      Object.assign(out, { w: info.w, h: info.h, duration: info.duration, thumb: info.thumb });
    } else if (/^audio\//.test(type)) {
      out.kind = 'audio';
    }
  } catch (e) {
    out.kind = 'file';      // nicht lesbar -> als normale Datei senden
  }
  return out;
};

/* ---------- Hochladen (in Stücken, mit Fortschritt) ----------------------- */

/**
 * Lädt eine vorbereitete Datei hoch und liefert die Datei-Beschreibung des Servers.
 * opts: { purpose, hint, onProgress(0..1), handle }   handle.cancel() bricht ab
 */
FK.media.upload = async function (item, opts) {
  opts = opts || {};
  const handle = opts.handle || {};
  const blob = item.blob;
  if (blob.size > FK.cfg.max_upload) {
    throw { error: 'too_large', message: 'Die Datei ist zu groß (maximal ' + FK.fmtSize(FK.cfg.max_upload) + ').' };
  }
  const init = await FK.api('files.init', { name: item.name, size: blob.size, purpose: opts.purpose || 'message' });
  const id = init.id;
  handle.cancel = () => { handle.cancelled = true; if (handle.xhr) handle.xhr.abort(); };
  const CHUNK = 1024 * 1024;
  try {
    let offset = 0, tries = 0;
    while (offset < blob.size) {
      if (handle.cancelled) throw { error: 'aborted', message: 'Abgebrochen.' };
      const piece = blob.slice(offset, offset + CHUNK);
      try {
        const r = await FK.apiRaw('files.chunk&id=' + id + '&offset=' + offset, piece,
          (loaded) => opts.onProgress && opts.onProgress(Math.min(0.99, (offset + loaded) / blob.size)), handle);
        offset = r.size;
        tries = 0;
      } catch (err) {
        if (err.error !== 'network' || ++tries > 4) throw err;
        await new Promise((res) => setTimeout(res, 1200 * tries));   // kurz warten und dasselbe Stück erneut senden
      }
    }
    if (item.thumb) {
      try { await FK.apiRaw('files.thumb&id=' + id, item.thumb, null, handle); } catch (e) { /* ohne Vorschau weiter */ }
    }
    const done = await FK.api('files.finish', { id, w: item.w, h: item.h, duration: item.duration, hint: opts.hint || '' });
    if (opts.onProgress) opts.onProgress(1);
    return done.file;
  } catch (err) {
    FK.api('files.cancel', { id }).catch(() => {});
    throw err;
  }
};

/** Profilbild wählen, quadratisch zuschneiden und hochladen. Liefert die Datei-ID oder null. */
FK.media.pickAvatar = function () {
  return new Promise((resolve) => {
    const $in = $('#fileAvatar').val('');
    $in.off('change').one('change', async function () {
      const file = this.files[0];
      if (!file) { resolve(null); return; }
      try {
        const img = await FK.media.loadImage(file);
        const main = await FK.media.toJpeg(img, img.naturalWidth, img.naturalHeight, { max: 640, quality: 0.88, square: true });
        const thumb = await FK.media.toJpeg(img, img.naturalWidth, img.naturalHeight, { max: 192, quality: 0.8, square: true });
        const f = await FK.media.upload({ blob: main.blob, name: 'profilbild.jpg', thumb: thumb.blob, w: main.w, h: main.h, duration: 0 }, { purpose: 'avatar' });
        resolve(f.id);
      } catch (err) {
        FK.ui.error(err.message ? err : { message: 'Das Bild konnte nicht verwendet werden.' });
        resolve(null);
      }
    });
    $in.trigger('click');
  });
};

/* ---------- Mikrofon ------------------------------------------------------- */

/** Bestes Aufnahmeformat, das dieser Browser beherrscht. */
FK.media.audioMime = function () {
  if (!window.MediaRecorder) return '';
  return ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
};

/**
 * Öffnet das Mikrofon. Liefert { stream, level(), close() };
 * level() gibt die aktuelle Lautstärke zwischen 0 und 1 zurück.
 */
FK.media.openMic = async function () {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    throw { error: 'unsupported', message: 'Dieses Gerät unterstützt keine Tonaufnahme (HTTPS erforderlich).' };
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    throw { error: 'mic', message: denied ? 'Kein Zugriff aufs Mikrofon. Bitte in den Einstellungen erlauben.' : 'Es wurde kein Mikrofon gefunden.' };
  }
  let analyser = null, source = null, data = null;
  const ctx = FK.sound.wake();
  if (ctx) {
    try {
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      data = new Uint8Array(analyser.fftSize);
    } catch (e) { analyser = null; }
  }
  return {
    stream,
    level() {
      if (!analyser) return 0;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
      return Math.min(1, Math.sqrt(sum / data.length) * 3.2);
    },
    close() {
      stream.getTracks().forEach((t) => t.stop());
      if (source) { try { source.disconnect(); } catch (e) { /* schon getrennt */ } }
    },
  };
};

/** Verdichtet gemessene Lautstärken (0..1) auf n Balken (0..100) für die Wellenform. */
FK.media.waveform = function (levels, n) {
  n = n || 40;
  if (!levels.length) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * levels.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * levels.length) / n));
    let max = 0;
    for (let j = a; j < b && j < levels.length; j++) max = Math.max(max, levels[j]);
    out.push(max);
  }
  // Auf einen typischen lauten Wert beziehen (nicht auf den einen lautesten Knacks),
  // damit die Wellenform auch bei leiser Sprache lebendig aussieht.
  const sorted = out.slice().sort((a, b) => a - b);
  const ref = Math.max(0.05, sorted[Math.floor(sorted.length * 0.9)]);
  return out.map((v) => Math.max(8, Math.round(Math.pow(Math.min(1, v / ref), 0.6) * 100)));
};

/* ---------- Sprachnachricht aufnehmen ------------------------------------- */

FK.recorder = {
  active: null,

  /** Aufnahme starten. onTick(ms, level) wird ca. 12× pro Sekunde aufgerufen. */
  async start(onTick, maxMs) {
    if (this.active) return;
    const mic = await FK.media.openMic();
    const mime = FK.media.audioMime();
    const rec = new MediaRecorder(mic.stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
    const session = { mic, rec, chunks: [], levels: [], startedAt: Date.now(), mime: rec.mimeType || mime || 'audio/webm' };
    rec.ondataavailable = (e) => { if (e.data && e.data.size) session.chunks.push(e.data); };
    rec.start(1000);
    session.timer = setInterval(() => {
      const lv = mic.level();
      session.levels.push(lv);
      const ms = Date.now() - session.startedAt;
      if (onTick) onTick(ms, lv);
      if (maxMs && ms >= maxMs) FK.fire('recorder:max');
    }, 80);
    this.active = session;
  },

  /** Aufnahme beenden. Liefert { blob, duration, waveform, mime } oder null (verworfen). */
  stop(discard) {
    const s = this.active;
    if (!s) return Promise.resolve(null);
    this.active = null;
    clearInterval(s.timer);
    return new Promise((resolve) => {
      s.rec.onstop = () => {
        s.mic.close();
        if (discard) { resolve(null); return; }
        const type = s.mime.split(';')[0];
        resolve({
          blob: new Blob(s.chunks, { type }),
          duration: Date.now() - s.startedAt,
          waveform: FK.media.waveform(s.levels, 40),
          mime: type,
        });
      };
      try { s.rec.stop(); } catch (e) { s.mic.close(); resolve(null); }
    });
  },
};

/* ---------- Audio-Wiedergabe (Sprachnachrichten, Funksprüche) -------------- */

FK.player = {
  audio: new Audio(),
  fileId: 0,
  rate: 1,

  /** HTML eines Players. opts: { tag: 'ptt' } zeigt das Funk-Symbol. */
  html(file, meta, opts) {
    opts = opts || {};
    const n = 34;
    let wave = meta && Array.isArray(meta.waveform) && meta.waveform.length ? meta.waveform : null;
    if (!wave) {                       // keine Wellenform bekannt -> gleichmäßiges, ruhiges Muster
      wave = [];
      let seed = file.id * 9301 + 49297;
      for (let i = 0; i < n; i++) { seed = (seed * 9301 + 49297) % 233280; wave.push(22 + (seed / 233280) * 60); }
    }
    let bars = '';
    for (let i = 0; i < n; i++) {
      const v = wave[Math.min(wave.length - 1, Math.floor((i * wave.length) / n))];
      bars += '<i style="height:' + Math.max(12, Math.round(v)) + '%"></i>';
    }
    const tag = opts.tag === 'ptt' ? '<span class="au-tag">' + FK.icon('radio') + 'Funk</span>' : '';
    return '<div class="m-audio" data-file="' + file.id + '" data-dur="' + (file.duration || 0) + '">' +
      '<button class="au-btn" aria-label="Abspielen">' + FK.icon('play', 'ic-play') + FK.icon('pause', 'ic-pause') + '</button>' +
      '<div class="au-mid"><div class="au-wave">' + bars + '</div>' +
      '<div class="au-info"><span class="au-time">' + FK.fmtDuration(file.duration || 0) + '</span>' + tag + '</div></div>' +
      '<button class="au-rate">1×</button></div>';
  },

  els() { return $('.m-audio[data-file="' + this.fileId + '"]'); },

  toggle(fileId, startFraction) {
    const a = this.audio;
    if (this.fileId === fileId && startFraction === undefined) {
      if (a.paused) a.play().catch(() => {}); else a.pause();
      return;
    }
    if (this.fileId !== fileId) {
      this.stop();
      this.fileId = fileId;
      a.src = FK.fileUrl(fileId);
      a.playbackRate = this.rate;
    }
    if (startFraction !== undefined) {
      const dur = this.duration();
      try { a.currentTime = Math.max(0, Math.min(dur - 0.1, dur * startFraction)); } catch (e) { /* noch nicht spulbar */ }
    }
    a.play().catch(() => FK.ui.toast('Die Aufnahme konnte nicht abgespielt werden.', 'error'));
  },

  /** Länge in Sekunden – aus der Datenbank, weil Browser-Aufnahmen sie nicht enthalten. */
  duration() {
    const d = +this.els().first().data('dur') / 1000;
    if (d > 0) return d;
    return isFinite(this.audio.duration) ? this.audio.duration : 0;
  },

  stop() {
    this.audio.pause();
    const $els = this.els();
    $els.removeClass('is-playing').find('.au-wave i').removeClass('is-on');
    $els.each(function () { $(this).find('.au-time').text(FK.fmtDuration(+$(this).data('dur'))); });
    this.fileId = 0;
  },

  cycleRate() {
    this.rate = this.rate === 1 ? 1.5 : this.rate === 1.5 ? 2 : 1;
    this.audio.playbackRate = this.rate;
    $('.au-rate').text(String(this.rate).replace('.', ',') + '×');
  },

  update() {
    const $els = this.els();
    if (!$els.length) return;
    const dur = this.duration();
    const frac = dur > 0 ? Math.min(1, this.audio.currentTime / dur) : 0;
    $els.each(function () {
      const $bars = $(this).find('.au-wave i');
      const on = Math.round(frac * $bars.length);
      $bars.each(function (i) { this.classList.toggle('is-on', i < on); });
    });
    $els.find('.au-time').text(FK.fmtDuration(this.audio.currentTime * 1000));
  },
};

(function () {
  const p = FK.player, a = p.audio;
  a.preload = 'auto';
  a.addEventListener('play', () => p.els().addClass('is-playing'));
  a.addEventListener('pause', () => p.els().removeClass('is-playing'));
  a.addEventListener('timeupdate', () => p.update());
  a.addEventListener('ended', () => {
    const $cur = $('#msgList .m-audio[data-file="' + p.fileId + '"]').closest('.msg');
    p.stop();
    // Nächste Sprachnachricht direkt im Anschluss abspielen
    const $next = $cur.nextAll('.msg').first();
    if ($next.length && $next.find('.m-audio').length) p.toggle(+$next.find('.m-audio').data('file'));
  });
  $(document).on('click', '.au-btn', function (e) {
    e.stopPropagation();
    p.toggle(+$(this).closest('.m-audio').data('file'));
  });
  $(document).on('click', '.au-rate', (e) => { e.stopPropagation(); p.cycleRate(); });
  $(document).on('click', '.au-wave', function (e) {
    e.stopPropagation();
    const r = this.getBoundingClientRect();
    p.toggle(+$(this).closest('.m-audio').data('file'), Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
  });
})();

/* ---------- Bildbetrachter ------------------------------------------------- */

FK.lightbox = {
  /** items: [{ kind:'image'|'video', fileId, title, sub, caption }] */
  open(items, index) {
    if (!items.length) return;
    let i = Math.max(0, Math.min(items.length - 1, index || 0));
    const $lb = $(
      '<div class="lightbox">' +
        '<div class="lightbox-head">' +
          '<button class="icon-btn" data-x="close">' + FK.icon('arrow-left') + '</button>' +
          '<div class="lightbox-title"><b></b><small></small></div>' +
          '<a class="icon-btn" data-x="dl" title="Herunterladen" download>' + FK.icon('download') + '</a>' +
        '</div>' +
        '<div class="lightbox-stage"></div>' +
        '<div class="lightbox-caption"></div>' +
      '</div>'
    ).appendTo('#layers');
    const $stage = $lb.find('.lightbox-stage');

    const show = () => {
      const it = items[i];
      FK.player.stop();
      $stage.find('video').each(function () { this.pause(); });
      const media = it.kind === 'video'
        ? '<video src="' + FK.fileUrl(it.fileId) + '" controls autoplay playsinline></video>'
        : '<img src="' + FK.fileUrl(it.fileId) + '" alt="">';
      $stage.html(media +
        (i > 0 ? '<button class="lightbox-nav prev">' + FK.icon('chevron-left') + '</button>' : '') +
        (i < items.length - 1 ? '<button class="lightbox-nav next">' + FK.icon('chevron-right') + '</button>' : ''));
      $lb.find('.lightbox-title b').text(it.title || '');
      $lb.find('.lightbox-title small').text(it.sub || '');
      $lb.find('.lightbox-caption').text(it.caption || '').toggle(!!it.caption);
      $lb.find('[data-x="dl"]').attr('href', FK.fileUrl(it.fileId, { dl: 1 }));
    };
    const step = (d) => { const n = i + d; if (n >= 0 && n < items.length) { i = n; show(); } };

    const entry = FK.nav.push(() => {
      $(document).off('keydown.lightbox');
      $stage.find('video').each(function () { this.pause(); });
      $lb.remove();
    });
    $lb.on('click', '[data-x="close"]', () => FK.nav.close(entry));
    $lb.on('click', '.prev', (e) => { e.stopPropagation(); step(-1); });
    $lb.on('click', '.next', (e) => { e.stopPropagation(); step(1); });
    $stage.on('click', (e) => { if (e.target === $stage[0]) FK.nav.close(entry); });
    $(document).on('keydown.lightbox', (e) => {
      if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
      else if (e.key === 'Escape') FK.nav.close(entry);
    });
    // Wischen nach links/rechts
    let x0 = null;
    $stage.on('touchstart', (e) => { x0 = e.originalEvent.touches.length === 1 ? e.originalEvent.touches[0].clientX : null; });
    $stage.on('touchend', (e) => {
      if (x0 === null) return;
      const dx = e.originalEvent.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1);
      x0 = null;
    });
    show();
  },
};
