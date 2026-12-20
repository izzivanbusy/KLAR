/**
 * Klar — animierte Kurz-Anleitung (Tour)
 * Jederzeit mit dem Kreuz schließbar. Merkt sich, dass sie gesehen wurde.
 *
 * KlarTour.init({ key: 'learn', steps: [...] })  → öffnet beim ersten Besuch automatisch
 * KlarTour.open()                                 → manuell öffnen (z.B. "? Anleitung")
 */
(function () {
  'use strict';

  const css = `
  #kt-overlay{position:fixed;inset:0;background:rgba(26,22,20,.55);display:none;align-items:center;justify-content:center;z-index:10000;padding:16px;font-family:'Inter',system-ui,sans-serif}
  #kt-overlay.open{display:flex}
  #kt-card{background:#F8F7F4;border-radius:24px;max-width:520px;width:100%;box-shadow:0 20px 60px rgba(26,22,20,.25);position:relative;overflow:hidden;animation:ktIn .25s ease}
  @keyframes ktIn{from{transform:translateY(12px) scale(.97);opacity:0}to{transform:none;opacity:1}}
  #kt-x{position:absolute;top:12px;right:14px;width:38px;height:38px;border-radius:50%;font-size:26px;line-height:1;color:#6D6460;background:rgba(255,255,255,.8);border:none;cursor:pointer;z-index:2}
  #kt-x:hover{background:#ECEAE5;color:#1A1614}
  #kt-stage{height:210px;background:#F2F0EC;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden}
  #kt-body{padding:22px 28px 8px}
  #kt-body h3{font-size:22px;font-weight:800;letter-spacing:-.02em;color:#1A1614}
  #kt-body p{font-size:15px;color:#6D6460;line-height:1.55;margin-top:8px;min-height:70px}
  #kt-foot{display:flex;align-items:center;justify-content:space-between;padding:12px 28px 22px;gap:12px}
  #kt-dots{display:flex;gap:6px}
  #kt-dots i{width:8px;height:8px;border-radius:50%;background:#CBC7C0;transition:all .2s}
  #kt-dots i.on{background:#C9521A;width:22px;border-radius:99px}
  .kt-btn{font-family:inherit;font-size:14px;font-weight:600;border-radius:12px;padding:10px 18px;border:1.5px solid transparent;cursor:pointer}
  .kt-prim{background:#C9521A;color:#fff}.kt-prim:hover{background:#AE4515}
  .kt-ghost{background:none;color:#6D6460}.kt-ghost:hover{color:#1A1614}
  #kt-never{font-size:12px;color:#9E9894;background:none;border:none;cursor:pointer;font-family:inherit;text-decoration:underline;padding:0 28px 18px;display:block}
  #kt-never:hover{color:#6D6460}

  /* ── Szenen ── */
  .sc{width:300px;position:relative}
  .mini{background:#fff;border:1.5px solid #E4E0DA;border-radius:12px;padding:10px 14px;font-size:14px;color:#1A1614;font-weight:500}
  .btnm{background:#C9521A;color:#fff;border-radius:10px;padding:9px 14px;font-size:13px;font-weight:700;display:inline-block}

  /* 1 Kurs */
  .s1-in{display:flex;gap:8px;align-items:center}
  .s1-type{overflow:hidden;white-space:nowrap;width:0;display:inline-block;vertical-align:bottom;border-right:2px solid #C9521A;animation:s1t 4s steps(10) infinite}
  @keyframes s1t{0%{width:0}40%,85%{width:10ch}100%{width:0}}
  .s1-btn{animation:s1b 4s infinite}
  @keyframes s1b{0%,40%{transform:scale(1)}48%{transform:scale(1.12)}56%,100%{transform:scale(1)}}
  .s1-chip{margin-top:12px;opacity:0;animation:s1c 4s infinite}
  @keyframes s1c{0%,55%{opacity:0;transform:translateY(8px)}65%,88%{opacity:1;transform:none}100%{opacity:0}}

  /* 2 Foto */
  .s2-drop{height:96px;border:2px dashed #CBC7C0;border-radius:14px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:8px;font-size:12px;color:#9E9894;margin-top:62px}
  .s2-page{position:absolute;left:105px;top:0;width:90px;height:112px;background:#fff;border:1.5px solid #CBC7C0;border-radius:6px;padding:10px 8px;box-shadow:0 6px 18px rgba(0,0,0,.12);animation:s2p 4s ease-in-out infinite}
  .s2-page b{display:block;height:5px;background:#E4E0DA;border-radius:3px;margin-bottom:7px}
  .s2-page b:nth-child(2){width:70%;background:#C9521A;opacity:.6}.s2-page b:nth-child(4){width:55%;background:#C9521A;opacity:.6}
  @keyframes s2p{0%{transform:translateY(-8px) rotate(-6deg);opacity:0}15%{opacity:1}45%,70%{transform:translateY(48px) rotate(0)}85%,100%{transform:translateY(48px);opacity:0}}
  .s2-bar{position:absolute;left:30px;right:30px;bottom:-26px;height:8px;background:#E4E0DA;border-radius:9px;overflow:hidden}
  .s2-bar i{display:block;height:100%;background:#C9521A;border-radius:9px;animation:s2b 4s infinite}
  @keyframes s2b{0%,45%{width:0}85%{width:100%}100%{width:100%}}

  /* 3 Prüfen */
  .s3-title{font-size:12px;color:#6D6460;margin-bottom:8px;font-weight:600}
  .s3-title span{display:inline-block;overflow:hidden;white-space:nowrap;vertical-align:bottom;width:0;color:#C9521A;border-right:2px solid #C9521A;animation:s3t 5s steps(15) infinite}
  @keyframes s3t{0%,5%{width:0}30%,90%{width:15ch}100%{width:0}}
  .s3-row{display:flex;gap:6px;margin-bottom:6px;opacity:0;animation:s3r 5s infinite}
  .s3-row span{flex:1;background:#fff;border:1.5px solid #E4E0DA;border-radius:8px;padding:6px 9px;font-size:12px}
  .s3-row.u span{background:#FFF8EE;border-color:#F8D48A}
  .s3-row:nth-child(2){animation-delay:.2s}.s3-row:nth-child(3){animation-delay:.5s}.s3-row:nth-child(4){animation-delay:.8s}
  @keyframes s3r{0%,8%{opacity:0;transform:translateY(8px)}18%,88%{opacity:1;transform:none}100%{opacity:0}}

  /* 4 Üben */
  .s4-word{text-align:center;font-size:24px;font-weight:800;margin-bottom:10px}
  .s4-in{position:relative;height:42px}
  .s4-in div{position:absolute;inset:0;border-radius:12px;border:2px solid;padding:9px 14px;font-size:14px;opacity:0}
  .s4-in .g{background:#EDF7F2;border-color:#1A7A4A;color:#1A7A4A;animation:s4a 6s infinite}
  .s4-in .y{background:#FFF8EE;border-color:#B87208;color:#B87208;animation:s4b 6s infinite}
  .s4-in .r{background:#FFF0EE;border-color:#C0392B;color:#C0392B;animation:s4c 6s infinite}
  @keyframes s4a{0%,3%{opacity:0}8%,30%{opacity:1}35%,100%{opacity:0}}
  @keyframes s4b{0%,35%{opacity:0}40%,63%{opacity:1}68%,100%{opacity:0}}
  @keyframes s4c{0%,68%{opacity:0}73%,96%{opacity:1}100%{opacity:0}}

  /* 5 Wiederholen */
  .s5-boxes{display:flex;gap:7px;justify-content:center;margin-top:30px}
  .s5-boxes div{width:46px;height:56px;border-radius:10px;background:#fff;border:1.5px solid #E4E0DA;font-size:11px;font-weight:700;color:#9E9894;display:flex;align-items:flex-end;justify-content:center;padding-bottom:5px}
  .s5-dot{position:absolute;top:2px;left:10px;width:28px;height:28px;border-radius:50%;background:#C9521A;color:#fff;font-size:12px;font-weight:800;display:flex;align-items:center;justify-content:center;animation:s5 7s ease-in-out infinite}
  @keyframes s5{0%,8%{transform:translateX(0)}22%,30%{transform:translateX(53px)}44%,52%{transform:translateX(106px)}66%,72%{transform:translateX(159px)}84%{transform:translateX(212px)}92%,100%{transform:translateX(0)}}
  .s5-cap{text-align:center;font-size:12px;color:#6D6460;margin-top:14px}

  @media (prefers-reduced-motion: reduce){#kt-card *{animation:none !important}.s1-type{width:10ch}.s1-chip,.s3-row{opacity:1}.s4-in .g{opacity:1}.s2-page{opacity:1;transform:translateY(40px)}}
  `;

  const SCENES = {
    course: `<div class="sc"><div class="s1-in"><div class="mini" style="flex:1"><span class="s1-type">Schwedisch</span></div><span class="btnm s1-btn">Kurs erstellen</span></div><div class="s1-chip"><span class="mini" style="display:inline-block">Izzi's Schwedisch →</span></div></div>`,
    photo: `<div class="sc" style="height:150px"><div class="s2-page"><b></b><b></b><b></b><b></b><b></b></div><div class="s2-drop">Foto hier ablegen</div><div class="s2-bar"><i></i></div></div>`,
    review: `<div class="sc"><div class="s3-title">Lektion: <span>Essen bestellen</span></div><div class="s3-row"><span>jag vill ha</span><span>ich möchte</span></div><div class="s3-row u"><span>notan</span><span>Rechnung ?</span></div><div class="s3-row"><span>en bord</span><span>ein Tisch</span></div></div>`,
    practice: `<div class="sc"><div class="s4-word">undrar om</div><div class="s4-in"><div class="g">wundern ob ✓ Richtig</div><div class="y">wundern ~ Fast richtig</div><div class="r">fragen ✗ Leider falsch</div></div></div>`,
    boxes: `<div class="sc" style="height:130px"><div class="s5-boxes"><div>Box 1</div><div>Box 2</div><div>Box 3</div><div>Box 4</div><div>Box 5</div></div><div class="s5-dot" style="top:-2px">✓</div><div class="s5-cap">Richtig: eine Box weiter. Falsch: zurück zu Box 1.</div></div>`
  };

  const DEFAULT_STEPS = [
    { scene: 'course', title: 'Kurs anlegen', text: 'Sag Klar, was du lernen möchtest, zum Beispiel „Schwedisch". Dein Kurs trägt automatisch deinen Namen.' },
    { scene: 'photo', title: 'Foto hochladen', text: 'Fotografiere eine Lehrbuchseite oder deine Notizen. Klar liest Gedrucktes und Handschrift und baut daraus deine Vokabelliste.' },
    { scene: 'review', title: 'Prüfen & speichern', text: 'Gelb markierte Zeilen waren unsicher. Korrigiere, was nötig ist. Die KI schlägt einen Titel für deine Lektion vor, du kannst ihn ändern.' },
    { scene: 'practice', title: 'Üben mit Feedback', text: 'Tippe die Übersetzung aus dem Kopf. Grün ist richtig, gelb fast richtig, rot falsch. Du bekommst immer einen kurzen Kommentar dazu.' },
    { scene: 'boxes', title: 'Wiederholen zur richtigen Zeit', text: 'Was du weißt, kommt seltener wieder, was du vergisst, schneller. So bleibt es im Gedächtnis, ohne dass du alles ständig wiederholst.' }
  ];

  let cfg = null, idx = 0, built = false;
  const $ = id => document.getElementById(id);
  const seenKey = () => 'klar_tour_' + (cfg ? cfg.key : 'x');
  const markSeen = () => { try { localStorage.setItem(seenKey(), '1'); } catch (e) {} };
  const isSeen = () => { try { return localStorage.getItem(seenKey()) === '1'; } catch (e) { return false; } };

  function build() {
    if (built) return; built = true;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const ov = document.createElement('div'); ov.id = 'kt-overlay'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = `<div id="kt-card"><button id="kt-x" aria-label="Anleitung schließen" title="Schließen">×</button>
      <div id="kt-stage"></div>
      <div id="kt-body"><h3 id="kt-h"></h3><p id="kt-p"></p></div>
      <div id="kt-foot"><button class="kt-btn kt-ghost" id="kt-back">Zurück</button><div id="kt-dots"></div><button class="kt-btn kt-prim" id="kt-next">Weiter</button></div>
      <button id="kt-never">Nicht mehr automatisch zeigen</button></div>`;
    document.body.appendChild(ov);
    $('kt-x').onclick = close;
    $('kt-never').onclick = close;
    $('kt-back').onclick = () => go(idx - 1);
    $('kt-next').onclick = () => idx >= cfg.steps.length - 1 ? close() : go(idx + 1);
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    document.addEventListener('keydown', e => {
      if (!ov.classList.contains('open')) return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') $('kt-next').click();
      if (e.key === 'ArrowLeft') go(idx - 1);
    });
  }

  function go(i) {
    if (i < 0 || i >= cfg.steps.length) return;
    idx = i; const s = cfg.steps[i];
    const stage = $('kt-stage'); stage.innerHTML = SCENES[s.scene] || '';   // neu rendern startet die Animation neu
    $('kt-h').textContent = s.title; $('kt-p').textContent = s.text;
    $('kt-dots').innerHTML = cfg.steps.map((_, k) => `<i class="${k === i ? 'on' : ''}"></i>`).join('');
    $('kt-back').style.visibility = i === 0 ? 'hidden' : 'visible';
    $('kt-next').textContent = i === cfg.steps.length - 1 ? 'Los geht\'s' : 'Weiter';
  }

  function open() { if (!cfg) return; build(); idx = 0; go(0); $('kt-overlay').classList.add('open'); }
  function close() { markSeen(); const o = $('kt-overlay'); if (o) o.classList.remove('open'); }

  window.KlarTour = {
    init(options) {
      cfg = { key: options.key || 'default', steps: options.steps || DEFAULT_STEPS };
      if (!isSeen()) setTimeout(open, 600);
    },
    open
  };
})();
