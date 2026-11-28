/* Droga do Miliona – dźwięki syntezowane w WebAudio (bez plików audio).
   Sfx.unlock()                – po kliknięciu (wymóg przeglądarek)
   Sfx.play(name, opts)        – efekt jednorazowy; opts.duration (ms) dla 'drumroll'
   Sfx.stop(name)              – wycisza trwający efekt (np. werbel, dzwonek)
   Sfx.bed(level) / stopBed()  – tło napięcia, rośnie ze szczeblem 1–12
   Sfx.setVolume(0–1), setMuted(b), setEnabled(b), isUnlocked()
   Charakter: telewizyjny, przełom wieków – blacha, kotły, dzwonki, pad. Własne motywy. */
(function () {
  'use strict';

  const AC = window.AudioContext || window.webkitAudioContext;
  let ctx = null;
  let master = null;
  let unlocked = false;
  let enabled = true;
  let muted = false;
  let volume = 0.8;
  let noiseBuf = null;
  let bed = null;
  const active = {};       // name → bus (GainNode) trwającego efektu

  const f = (m) => 440 * Math.pow(2, (m - 69) / 12);   // MIDI → Hz

  function gainValue() { return muted || !enabled ? 0 : volume; }
  function applyGain() {
    if (!master) return;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(gainValue(), ctx.currentTime, 0.05);
  }

  function unlock() {
    if (!AC) return false;
    try {
      if (!ctx) {
        ctx = new AC();
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 4;
        comp.attack.value = 0.004; comp.release.value = 0.25;
        master = ctx.createGain();
        master.gain.value = gainValue();
        master.connect(comp);
        comp.connect(ctx.destination);
        // szum biały do werbla, szelestów, talerzy
        noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const d = noiseBuf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (ctx.state === 'suspended') ctx.resume();
      // krótki cichy bufor – odblokowanie na iOS
      const b = ctx.createBufferSource();
      b.buffer = ctx.createBuffer(1, 1, 22050);
      b.connect(ctx.destination);
      b.start(0);
      unlocked = true;
    } catch (e) { unlocked = false; }
    return unlocked;
  }

  // ---------- Prymitywy ----------
  function env(g, t0, peak, attack, dur, release) {
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peak, t0 + attack);
    g.gain.setTargetAtTime(0.0001, t0 + Math.max(attack, dur - release), release / 4);
  }

  function tone(dest, type, freq, t0, dur, o) {
    o = o || {};
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + (o.glide || dur));
    if (o.detune) osc.detune.value = o.detune;
    env(g, t0, o.gain == null ? 0.2 : o.gain, o.attack || 0.005, dur, o.release || dur * 0.6);
    osc.connect(g);
    g.connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.6);
    return osc;
  }

  function noise(dest, t0, dur, o) {
    o = o || {};
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = o.filter || 'bandpass';
    flt.frequency.setValueAtTime(o.freq || 1500, t0);
    if (o.to) flt.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
    flt.Q.value = o.q == null ? 1 : o.q;
    const g = ctx.createGain();
    env(g, t0, o.gain == null ? 0.2 : o.gain, o.attack || 0.002, dur, o.release || dur * 0.7);
    src.connect(flt); flt.connect(g); g.connect(dest);
    src.start(t0, Math.random());
    src.stop(t0 + dur + 0.5);
  }

  // „Blacha”: dwie piły na nutę przez filtr otwierający się na ataku
  function brass(dest, notes, t0, dur, o) {
    o = o || {};
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 2;
    const base = o.cutoff || 900;
    flt.frequency.setValueAtTime(base * 0.4, t0);
    flt.frequency.exponentialRampToValueAtTime(base * 3.2, t0 + 0.06);
    flt.frequency.setTargetAtTime(base, t0 + 0.08, Math.min(0.4, dur / 3));
    const g = ctx.createGain();
    env(g, t0, o.gain == null ? 0.16 : o.gain, o.attack || 0.02, dur, o.release || 0.35);
    flt.connect(g); g.connect(dest);
    notes.forEach((m) => {
      [-7, 7].forEach((det) => tone(flt, 'sawtooth', f(m), t0, dur + 0.3, { gain: 0.5 / notes.length, attack: 0.003, release: 0.5, detune: det }));
    });
  }

  function bell(dest, m, t0, dur, gain) {
    const fr = f(m);
    [[1, 1], [2.76, 0.35], [5.4, 0.14]].forEach(([k, a]) => {
      tone(dest, 'sine', fr * k, t0, dur / k + 0.05, { gain: (gain || 0.12) * a, attack: 0.002, release: dur / k });
    });
  }

  function pad(dest, notes, t0, dur, o) {
    o = o || {};
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = o.cutoff || 700;
    const g = ctx.createGain();
    env(g, t0, o.gain == null ? 0.1 : o.gain, o.attack || 0.25, dur, o.release || dur * 0.5);
    flt.connect(g); g.connect(dest);
    notes.forEach((m) => {
      tone(flt, 'sawtooth', f(m), t0, dur + 0.5, { gain: 0.4 / notes.length, attack: 0.01, release: dur, detune: -5 });
      tone(flt, 'triangle', f(m), t0, dur + 0.5, { gain: 0.5 / notes.length, attack: 0.01, release: dur, detune: 6 });
    });
  }

  function timpani(dest, t0, freq, gain) {
    tone(dest, 'sine', freq || 80, t0, 0.9, { to: (freq || 80) * 0.72, glide: 0.5, gain: gain || 0.5, attack: 0.003, release: 0.7 });
    noise(dest, t0, 0.08, { filter: 'lowpass', freq: 400, gain: (gain || 0.5) * 0.4 });
  }

  function cymbal(dest, t0, dur, gain) {
    noise(dest, t0, dur, { filter: 'highpass', freq: 6000, q: 0.5, gain: gain || 0.08, release: dur * 0.9 });
  }

  // ---------- Efekty ----------
  const sounds = {
    join(d, t) {
      bell(d, 86, t, 0.5, 0.08);
      bell(d, 93, t + 0.07, 0.6, 0.06);
    },
    fffStart(d, t) {
      noise(d, t, 0.6, { freq: 300, to: 4000, q: 2, gain: 0.18, attack: 0.4, release: 0.15 });
      timpani(d, t + 0.55, 73, 0.45);
      brass(d, [50, 57, 62, 66], t + 0.55, 0.9, { gain: 0.15, cutoff: 1100 });
      cymbal(d, t + 0.55, 1.2, 0.05);
    },
    tick(d, t) {
      noise(d, t, 0.035, { freq: 2600, q: 9, gain: 0.35 });
      tone(d, 'sine', 1250, t, 0.05, { gain: 0.08, attack: 0.001, release: 0.04 });
    },
    fffReveal(d, t) {
      [72, 76, 79, 84, 88, 91].forEach((m, i) => bell(d, m, t + i * 0.055, 0.9, 0.08));
      pad(d, [60, 67, 72, 76], t, 1.4, { gain: 0.07, cutoff: 1600, attack: 0.05 });
      cymbal(d, t, 1.4, 0.04);
    },
    winner(d, t) {
      timpani(d, t, 70, 0.4);
      brass(d, [58, 65, 70, 74], t, 0.16, { gain: 0.15, release: 0.08 });
      brass(d, [58, 65, 70, 74], t + 0.2, 0.16, { gain: 0.15, release: 0.08 });
      brass(d, [63, 67, 70, 75], t + 0.42, 0.5, { gain: 0.16 });
      brass(d, [58, 65, 70, 74, 77], t + 0.95, 1.4, { gain: 0.17, cutoff: 1200 });
      timpani(d, t + 0.95, 58, 0.5);
      cymbal(d, t + 0.95, 1.6, 0.06);
    },
    questionIn(d, t) {
      tone(d, 'sine', 110, t, 1.1, { to: 38, glide: 0.8, gain: 0.5, attack: 0.004, release: 0.8 });
      noise(d, t, 0.55, { freq: 200, to: 1800, q: 1.5, gain: 0.12, attack: 0.25, release: 0.2 });
      pad(d, [45, 52, 57, 60], t + 0.05, 1.8, { gain: 0.08, cutoff: 650, attack: 0.08 });
    },
    answerIn(d, t) {
      noise(d, t, 0.22, { freq: 900, to: 3200, q: 3, gain: 0.07, attack: 0.1, release: 0.1 });
      tone(d, 'triangle', f(76), t + 0.08, 0.3, { gain: 0.07, attack: 0.004, release: 0.25 });
      tone(d, 'sine', f(88), t + 0.08, 0.25, { gain: 0.03, attack: 0.002, release: 0.2 });
    },
    select(d, t) {
      brass(d, [57, 64, 69, 72], t, 0.32, { gain: 0.12, cutoff: 1000, release: 0.2 });
      bell(d, 81, t, 0.4, 0.05);
    },
    lock(d, t) {
      timpani(d, t, 62, 0.45);
      brass(d, [45, 52, 57, 60, 64], t, 2.3, { gain: 0.15, cutoff: 700, attack: 0.03, release: 1.4 });
      pad(d, [33, 45], t, 2.6, { gain: 0.12, cutoff: 300, attack: 0.02 });
    },
    drumroll(d, t, o) {
      const dur = Math.max(0.6, ((o && o.duration) || 2500) / 1000);
      let x = 0;
      while (x < dur) {
        const p = x / dur;
        noise(d, t + x, 0.06, { freq: 2200, q: 0.8, gain: 0.05 + p * p * 0.22, release: 0.05 });
        x += 0.072 - p * 0.03;
      }
      // narastający niski ton pod werblem
      const flt = ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(200, t);
      flt.frequency.exponentialRampToValueAtTime(1400, t + dur);
      flt.connect(d);
      tone(flt, 'sawtooth', f(33), t, dur, { to: f(40), glide: dur, gain: 0.14, attack: dur * 0.8, release: 0.05 });
      tone(flt, 'sawtooth', f(45), t, dur, { to: f(52), glide: dur, gain: 0.08, attack: dur * 0.8, release: 0.05, detune: 8 });
    },
    correct(d, t) {
      timpani(d, t, 80, 0.45);
      brass(d, [60, 64, 67, 72, 76], t, 1.7, { gain: 0.17, cutoff: 1500, release: 0.9 });
      [84, 88, 91, 96].forEach((m, i) => bell(d, m, t + 0.04 + i * 0.07, 1.2, 0.06));
      cymbal(d, t, 1.8, 0.07);
    },
    wrong(d, t) {
      tone(d, 'sawtooth', f(52), t, 1.3, { to: f(40), glide: 1.1, gain: 0.12, attack: 0.01, release: 0.6 });
      tone(d, 'sawtooth', f(55), t, 1.3, { to: f(43), glide: 1.1, gain: 0.1, attack: 0.01, release: 0.6, detune: 12 });
      tone(d, 'sine', 70, t, 1.2, { to: 36, glide: 1, gain: 0.45, attack: 0.004, release: 0.9 });
      noise(d, t, 0.5, { filter: 'lowpass', freq: 500, gain: 0.12 });
    },
    fifty(d, t) {
      [0, 0.24].forEach((x) => {
        noise(d, t + x, 0.35, { freq: 3500, to: 260, q: 2, gain: 0.14, attack: 0.02, release: 0.25 });
        tone(d, 'triangle', f(79), t + x, 0.3, { to: f(67), glide: 0.25, gain: 0.07, attack: 0.003, release: 0.2 });
      });
    },
    audienceStart(d, t) {
      [69, 72, 76, 81, 76, 72, 76, 81].forEach((m, i) => tone(d, 'triangle', f(m), t + i * 0.09, 0.16, { gain: 0.07, attack: 0.004, release: 0.1 }));
      noise(d, t, 1.4, { freq: 700, q: 0.7, gain: 0.05, attack: 0.4, release: 0.6 });
      pad(d, [57, 64, 69], t, 1.2, { gain: 0.05, cutoff: 1200 });
    },
    phoneRing(d, t) {
      // dwa sygnały dzwonka (440+480 Hz, przerywane 25 Hz)
      [0, 1.4].forEach((x) => {
        const g = ctx.createGain();
        g.gain.value = 0;
        const lfo = ctx.createOscillator();
        lfo.type = 'square';
        lfo.frequency.value = 25;
        const lg = ctx.createGain();
        lg.gain.value = 0.5;
        lfo.connect(lg); lg.connect(g.gain);
        const out = ctx.createGain();
        env(out, t + x, 0.14, 0.01, 0.9, 0.05);
        g.connect(out); out.connect(d);
        [440, 480].forEach((fr) => {
          const o = ctx.createOscillator();
          o.frequency.value = fr;
          o.connect(g);
          o.start(t + x); o.stop(t + x + 1);
        });
        lfo.start(t + x); lfo.stop(t + x + 1);
      });
    },
    safe(d, t) {
      // kwota gwarantowana: dwa krótkie akordy w górę i wybrzmiewający z dzwonkami
      timpani(d, t, 66, 0.4);
      brass(d, [55, 62, 67, 71], t, 0.2, { gain: 0.15, release: 0.1 });
      brass(d, [60, 64, 67, 72], t + 0.24, 0.2, { gain: 0.15, release: 0.1 });
      brass(d, [62, 67, 71, 74, 79], t + 0.5, 1.5, { gain: 0.17, cutoff: 1400, release: 0.9 });
      [86, 91, 95, 98].forEach((m, i) => bell(d, m, t + 0.55 + i * 0.08, 1.3, 0.06));
      cymbal(d, t + 0.5, 1.6, 0.06);
    },
    walkAway(d, t) {
      [79, 76, 72, 67].forEach((m, i) => bell(d, m, t + i * 0.16, 1.2, 0.08));
      pad(d, [48, 55, 60, 64], t + 0.1, 2.2, { gain: 0.09, cutoff: 900 });
    },
    win(d, t) {
      // kotły, potem fanfara I–IV–V–I (Bb), dzwonki i talerz
      for (let i = 0; i < 12; i++) timpani(d, t + i * 0.06, 58, 0.12 + i * 0.025);
      brass(d, [58, 65, 70, 74], t + 0.8, 0.18, { gain: 0.16, release: 0.08 });
      brass(d, [58, 65, 70, 74], t + 1.02, 0.18, { gain: 0.16, release: 0.08 });
      brass(d, [63, 67, 70, 75], t + 1.26, 0.55, { gain: 0.17, cutoff: 1200 });
      brass(d, [65, 69, 72, 77], t + 1.9, 0.5, { gain: 0.17, cutoff: 1300 });
      brass(d, [58, 65, 70, 74, 77, 82], t + 2.5, 2.6, { gain: 0.19, cutoff: 1600, release: 1.4 });
      timpani(d, t + 2.5, 58, 0.6);
      cymbal(d, t + 2.5, 3, 0.09);
      [82, 86, 89, 94, 98].forEach((m, i) => bell(d, m, t + 2.6 + i * 0.09, 1.6, 0.06));
      [94, 89, 86, 82].forEach((m, i) => bell(d, m, t + 3.4 + i * 0.12, 1.4, 0.04));
    },
    gameOver(d, t) {
      pad(d, [53, 56, 60], t, 1.1, { gain: 0.11, cutoff: 800, attack: 0.05 });
      pad(d, [52, 55, 60], t + 1.0, 2.2, { gain: 0.11, cutoff: 650, attack: 0.1 });
      tone(d, 'sine', f(36), t, 3, { gain: 0.18, attack: 0.05, release: 2 });
    },
  };

  function canPlay() { return !!(ctx && unlocked && enabled); }

  function play(name, opts) {
    if (!canPlay() || !sounds[name]) return;
    if (ctx.state === 'suspended') ctx.resume();
    try {
      stop(name);
      const bus = ctx.createGain();
      bus.connect(master);
      active[name] = bus;
      sounds[name](bus, ctx.currentTime + 0.02, opts || {});
    } catch (e) { /* nic – dźwięk nie może psuć ekranu */ }
  }

  function stop(name) {
    const bus = active[name];
    if (!bus || !ctx) return;
    delete active[name];
    try {
      bus.gain.setTargetAtTime(0, ctx.currentTime, 0.06);
      setTimeout(() => { try { bus.disconnect(); } catch (e) { /* nic */ } }, 600);
    } catch (e) { /* nic */ }
  }

  // ---------- Tło napięcia ----------
  function bedLevel(level) {
    const L = Math.max(1, Math.min(12, level | 0 || 1));
    return {
      cutoff: 160 + L * 38,
      gain: 0.05 + L * 0.007,
      pulse: 0.55 + L * 0.09,          // Hz – „puls” narasta
      depth: 0.15 + L * 0.03,
      tension: L >= 7 ? 0.012 + (L - 7) * 0.004 : 0,
    };
  }

  function startBed(level) {
    const p = bedLevel(level);
    const t = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(1, t + 1.2);
    out.connect(master);
    const flt = ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.Q.value = 3;
    flt.frequency.value = p.cutoff;
    const amp = ctx.createGain();
    amp.gain.value = p.gain;
    flt.connect(amp); amp.connect(out);
    const oscs = [];
    [[33, 0, 'sawtooth', 0.5], [33, 9, 'sawtooth', 0.4], [40, -6, 'sawtooth', 0.3], [21, 0, 'sine', 0.9]].forEach(([m, det, type, a]) => {
      const o = ctx.createOscillator();
      o.type = type; o.frequency.value = f(m); o.detune.value = det;
      const g = ctx.createGain(); g.gain.value = a;
      o.connect(g); g.connect(flt); o.start(t); oscs.push(o);
    });
    // napięcie na wyższych szczeblach: cichy ton małej nony
    const ten = ctx.createOscillator();
    ten.type = 'triangle'; ten.frequency.value = f(58);
    const tenG = ctx.createGain(); tenG.gain.value = p.tension;
    ten.connect(tenG); tenG.connect(out); ten.start(t); oscs.push(ten);
    // puls (LFO na głośności)
    const lfo = ctx.createOscillator();
    lfo.type = 'sine'; lfo.frequency.value = p.pulse;
    const lfoG = ctx.createGain(); lfoG.gain.value = p.gain * p.depth;
    lfo.connect(lfoG); lfoG.connect(amp.gain); lfo.start(t); oscs.push(lfo);
    bed = { out, flt, amp, lfo, lfoG, tenG, oscs, level };
  }

  function setBed(level) {
    if (!canPlay()) return;
    if (!bed) { startBed(level); return; }
    if (bed.level === level) return;
    const p = bedLevel(level);
    const t = ctx.currentTime;
    bed.flt.frequency.setTargetAtTime(p.cutoff, t, 0.6);
    bed.amp.gain.setTargetAtTime(p.gain, t, 0.6);
    bed.lfo.frequency.setTargetAtTime(p.pulse, t, 0.6);
    bed.lfoG.gain.setTargetAtTime(p.gain * p.depth, t, 0.6);
    bed.tenG.gain.setTargetAtTime(p.tension, t, 0.6);
    bed.level = level;
  }

  function stopBed() {
    if (!bed || !ctx) return;
    const b = bed;
    bed = null;
    try {
      b.out.gain.cancelScheduledValues(ctx.currentTime);
      b.out.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.25);
      b.oscs.forEach((o) => o.stop(ctx.currentTime + 1.5));
      setTimeout(() => { try { b.out.disconnect(); } catch (e) { /* nic */ } }, 1800);
    } catch (e) { /* nic */ }
  }

  window.Sfx = {
    unlock,
    play,
    stop,
    bed: setBed,
    stopBed,
    isUnlocked() { return unlocked; },
    isSupported() { return !!AC; },
    setVolume(v) { volume = Math.max(0, Math.min(1, Number(v) || 0)); applyGain(); },
    getVolume() { return volume; },
    setMuted(m) { muted = !!m; applyGain(); },
    isMuted() { return muted; },
    setEnabled(e) {
      enabled = e !== false;
      if (!enabled) { stopBed(); Object.keys(active).forEach(stop); }
      applyGain();
    },
    names: Object.keys(sounds),
  };
})();
