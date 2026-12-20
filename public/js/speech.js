/**
 * Klar — Aussprache-Helfer (Vorlesen + Spracherkennung)
 * Nutzt die eingebauten Browser-Funktionen (Web Speech API): kostenlos, keine Schlüssel.
 * Qualität und Sprachen hängen vom Gerät/Browser ab.
 *
 * KlarSpeech.langCode('Schwedisch') -> 'sv-SE'
 * KlarSpeech.speak(text, lang)      -> liest vor
 * KlarSpeech.hasVoice(lang)         -> gibt es eine passende Stimme?
 * KlarSpeech.canListen()            -> Spracherkennung verfügbar?
 * KlarSpeech.listen(lang)           -> Promise<{ transcript, confidence }>
 * KlarSpeech.similarity(a, b)       -> 0..1
 */
(function () {
  'use strict';

  const NAMES = {
    deutsch: 'de-DE', german: 'de-DE', englisch: 'en-GB', english: 'en-GB', schwedisch: 'sv-SE', swedish: 'sv-SE',
    französisch: 'fr-FR', french: 'fr-FR', spanisch: 'es-ES', spanish: 'es-ES', italienisch: 'it-IT', italian: 'it-IT',
    portugiesisch: 'pt-PT', portuguese: 'pt-PT', niederländisch: 'nl-NL', dutch: 'nl-NL', holländisch: 'nl-NL',
    dänisch: 'da-DK', danish: 'da-DK', norwegisch: 'nb-NO', norwegian: 'nb-NO', finnisch: 'fi-FI', finnish: 'fi-FI',
    isländisch: 'is-IS', polnisch: 'pl-PL', polish: 'pl-PL', tschechisch: 'cs-CZ', czech: 'cs-CZ', slowakisch: 'sk-SK',
    ungarisch: 'hu-HU', hungarian: 'hu-HU', rumänisch: 'ro-RO', romanian: 'ro-RO', bulgarisch: 'bg-BG', kroatisch: 'hr-HR',
    serbisch: 'sr-RS', russisch: 'ru-RU', russian: 'ru-RU', ukrainisch: 'uk-UA', ukrainian: 'uk-UA', türkisch: 'tr-TR', turkish: 'tr-TR',
    griechisch: 'el-GR', greek: 'el-GR', arabisch: 'ar-SA', arabic: 'ar-SA', hebräisch: 'he-IL', hebrew: 'he-IL',
    persisch: 'fa-IR', farsi: 'fa-IR', hindi: 'hi-IN', japanisch: 'ja-JP', japanese: 'ja-JP', chinesisch: 'zh-CN', chinese: 'zh-CN',
    koreanisch: 'ko-KR', korean: 'ko-KR', thai: 'th-TH', vietnamesisch: 'vi-VN', indonesisch: 'id-ID', latein: 'it-IT'
  };

  function langCode(name) {
    const k = String(name || '').toLowerCase().trim();
    if (!k) return 'en-US';
    if (NAMES[k]) return NAMES[k];
    if (/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(k)) return k; // schon ein Sprachcode
    return 'en-US';
  }

  let voices = [];
  function loadVoices() { if ('speechSynthesis' in window) voices = speechSynthesis.getVoices() || []; }
  if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.addEventListener('voiceschanged', loadVoices); }

  function pickVoice(lang) {
    const l = lang.toLowerCase().replace('_', '-'), base = l.slice(0, 2);
    const cand = voices.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(base));
    return cand.find(v => v.lang.toLowerCase().replace('_', '-') === l) || cand[0] || null;
  }
  function hasVoice(lang) { loadVoices(); return !!pickVoice(lang); }

  function speak(text, lang, onend) {
    if (!('speechSynthesis' in window) || !text) return false;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang; const v = pickVoice(lang); if (v) u.voice = v;
    u.rate = 0.9;
    if (onend) { u.onend = () => onend(true); u.onerror = () => onend(false); }
    speechSynthesis.speak(u);
    return true;
  }

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

  let rec = null, abortServer = null;
  function stopListening() { try { if (rec) rec.abort(); } catch (e) {} rec = null; if (abortServer) { abortServer(); abortServer = null; } }
  function stopSpeaking() { if ('speechSynthesis' in window) speechSynthesis.cancel(); }

  // Server-Erkennung (Aufnahme -> Whisper) ist zuverlässiger als die Browser-Funktion
  const useServer = () => !!(window.KLAR_CONFIG && window.KLAR_CONFIG.serverStt && window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const canListen = () => useServer() || !!SR;

  function listenBrowser(lang) {
    return new Promise((resolve, reject) => {
      if (!SR) return reject(new Error('unsupported'));
      const r = new SR(); rec = r; r.lang = lang; r.interimResults = false; r.maxAlternatives = 3; r.continuous = false;
      let done = false;
      r.onresult = e => { done = true; const a = e.results[0][0]; resolve({ transcript: a.transcript, confidence: a.confidence }); };
      r.onerror = e => { if (!done) { done = true; reject(new Error(e.error || 'error')); } };
      r.onend = () => { if (!done) { done = true; reject(new Error('no-speech')); } };
      try { r.start(); } catch (e) { reject(e); }
    });
  }

  function blobToBase64(blob) {
    return new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1]); f.onerror = rej; f.readAsDataURL(blob); });
  }

  async function listenServer(lang) {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { throw new Error('not-allowed'); }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(m => MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = []; mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    const AC = window.AudioContext || window.webkitAudioContext; const ctx = new AC(); try { await ctx.resume(); } catch (e) {}
    const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    const cleanup = () => { clearInterval(tick); try { stream.getTracks().forEach(t => t.stop()); } catch (e) {} try { ctx.close(); } catch (e) {} abortServer = null; };
    let spoke = false, silentSince = 0, noise = 0, aborted = false, tick;
    const t0 = Date.now();

    const blob = await new Promise((resolve, reject) => {
      abortServer = () => { aborted = true; try { mr.stop(); } catch (e) {} };
      mr.onstop = () => { cleanup(); if (aborted) return reject(new Error('aborted')); if (!spoke) return reject(new Error('no-speech')); resolve(new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' })); };
      mr.start();
      tick = setInterval(() => {
        an.getByteTimeDomainData(buf); let m = 0; for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i] - 128));
        const now = Date.now(), el = now - t0;
        if (el < 400) { noise = Math.max(noise, m); return; }       // Grundrauschen messen
        const loud = m > Math.max(14, noise * 2.2);
        if (loud) { spoke = true; silentSince = 0; }
        else if (spoke) { silentSince = silentSince || now; if (now - silentSince > 1300) { try { mr.stop(); } catch (e) {} } }
        if (!spoke && el > 7000) { try { mr.stop(); } catch (e) {} }  // niemand spricht
        if (el > 25000) { try { mr.stop(); } catch (e) {} }
      }, 100);
    });

    const session = (await window.Klar.getSupabase().auth.getSession()).data.session;
    const r = await fetch('/api/learn/transcribe', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
      body: JSON.stringify({ audioBase64: await blobToBase64(blob), mimeType: blob.type, language: String(lang).slice(0, 2).toLowerCase() })
    });
    if (!r.ok) throw new Error('server');
    const out = await r.json();
    if (!out.text || !out.text.trim()) throw new Error('no-speech');
    return { transcript: out.text.trim(), confidence: null };
  }

  async function listen(lang) {
    if (useServer()) {
      try { return await listenServer(lang); }
      catch (e) { if (e.message !== 'server' || !SR) throw e; /* Server-Erkennung nicht erreichbar: Browser-Erkennung versuchen */ }
    }
    return listenBrowser(lang);
  }

  const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
  function lev(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  function similarity(a, b) {
    const x = norm(a), y = norm(b); if (!x && !y) return 1; if (!x || !y) return 0;
    return 1 - lev(x, y) / Math.max(x.length, y.length);
  }

  window.KlarSpeech = { langCode, speak, hasVoice, canListen, listen, similarity, stopListening, stopSpeaking };
})();
