/**
 * Klar — Express Server
 *
 * Responsibilities:
 *  1. Serve all static files from /public
 *  2. Inject Supabase config into every HTML page (no hardcoded keys in JS)
 *  3. POST /api/chat — lesson-specific tutor (SSE)
 *  4. POST /api/companion — KLARÖ, the AI learning companion (SSE)
 *  5. POST /api/admin/upload — upload PDF to Supabase Storage (admin only)
 */

require('dotenv').config();

const express    = require('express');
const cors       = require('cors');
const path       = require('path');
const fs         = require('fs');
const Anthropic  = require('@anthropic-ai/sdk');
const { buildKlaroPrompt } = require('./klaro');

const app = express();
const port = process.env.PORT || 3000;

// ── Clients ──────────────────────────────────────────────────
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── Config injected into every HTML page ─────────────────────
const CLIENT_CONFIG = {
  supabaseUrl:     process.env.SUPABASE_URL,
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY,
  adminEmail:      process.env.ADMIN_EMAIL,
  serverStt:       !!process.env.OPENAI_API_KEY,   // Spracherkennung per Server (Whisper)
};

function configScript() {
  return `<script>window.KLAR_CONFIG = ${JSON.stringify(CLIENT_CONFIG)};</script>`;
}

// ── Middleware ────────────────────────────────────────────────
app.use(cors({ origin: process.env.APP_URL || '*' }));
app.use(express.json({ limit: '12mb' })); // Fotos kommen als base64

// Inject KLAR_CONFIG into every .html file before sending it
app.use((req, res, next) => {
  if (!req.path.endsWith('.html') && req.path !== '/') return next();

  let filePath;
  if (req.path === '/') {
    filePath = path.join(__dirname, 'public', 'index.html');
  } else {
    filePath = path.join(__dirname, 'public', req.path);
  }

  if (!fs.existsSync(filePath)) return next();

  let html = fs.readFileSync(filePath, 'utf8');
  // Inject config right before </head>
  html = html.replace('</head>', `${configScript()}\n<script src="/js/companion.js" defer></script>\n</head>`);
  res.setHeader('Content-Type', 'text/html');
  res.send(html);
});

// Static files (CSS, JS, images — NOT html, handled above)
app.use(express.static(path.join(__dirname, 'public'), { index: false }));


// ── POST /api/chat ────────────────────────────────────────────
/**
 * Body: {
 *   messages:      [{ role: 'user'|'assistant', content: string }]
 *   lessonContext: { number, title, level, description }
 *   userId:        string  (for basic validation)
 * }
 *
 * Streams back Server-Sent Events:
 *   data: { text: "..." }  — partial token
 *   data: [DONE]           — end of stream
 */
app.post('/api/chat', async (req, res) => {
  const { messages, lessonContext } = req.body;

  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'messages array required' });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'Anthropic API key not configured' });
  }

  // Build the German tutor system prompt
  const systemPrompt = buildSystemPrompt(lessonContext);

  // Set up SSE
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // for nginx
  res.flushHeaders();

  try {
    const stream = anthropic.messages.stream({
      model:      'claude-haiku-4-5-20251001',  // fast + affordable for chat
      max_tokens: 1024,
      system:     systemPrompt,
      messages:   messages.slice(-20),           // cap context to last 20 messages
    });

    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        res.write(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`);
      }
    }

    res.write('data: [DONE]\n\n');
    res.end();

  } catch (err) {
    console.error('[/api/chat] Error:', err.message);
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  }
});


// ── POST /api/companion ───────────────────────────────────────
/**
 * KLARÖ — the AI learning companion for Klar.
 * Body: { messages: [{ role, content }] }
 * Streams SSE identical to /api/chat
 */
app.post('/api/companion', async (req, res) => {
  const { messages, context, mode } = req.body;

  if (!messages || !Array.isArray(messages)) {
    return res.status(400).json({ error: 'messages array required' });
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'Anthropic API key not configured' });
  }

  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  try {
    const stream = anthropic.messages.stream({
      model:      'claude-haiku-4-5-20251001',
      max_tokens: 1500,
      system:     buildKlaroPrompt(mode === 'teacher' ? 'teacher' : 'learner', context),
      messages:   messages.slice(-30),
    });

    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        res.write(`data: ${JSON.stringify({ text: event.delta.text })}\n\n`);
      }
    }

    res.write('data: [DONE]\n\n');
    res.end();

  } catch (err) {
    console.error('[/api/companion] Error:', err.message);
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  }
});


// ── POST /api/learn/extract ───────────────────────────────────
/**
 * Foto von handgeschriebenen Notizen → strukturiertes Vokabular (Claude Vision).
 * Header: Authorization: Bearer <supabase access token>
 * Body:   { imageBase64, mediaType, language, nativeLanguage }
 * Returns: { items: [{ word, translation, example, note, uncertain }] }
 */
app.post('/api/learn/extract', async (req, res) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Not logged in' });

    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: { user }, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !user) return res.status(401).json({ error: 'Invalid session' });

    const { imageBase64, mediaType, language, nativeLanguage } = req.body;
    const okTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!imageBase64 || !okTypes.includes(mediaType)) {
      return res.status(400).json({ error: 'Bitte JPG, PNG oder WebP hochladen.' });
    }

    const prompt = `Das Foto zeigt handschriftliche Lernnotizen einer Person, die ${language || 'eine Sprache'} lernt. Ihre Muttersprache: ${nativeLanguage || 'Deutsch'}.

Das Foto kann eine bedruckte Lehrbuchseite mit handschriftlichen Ergänzungen sein. Berücksichtige ALLE Inhalte: den gedruckten Text des Lehrbuchs (Vokabeln, Wendungen, Beispielsätze, Grammatikkästen) UND die handschriftlichen Notizen, Übersetzungen und Mindmaps. Handschriftliche Übersetzungen haben Vorrang vor eigenen Ergänzungen. Fasse Doppeltes zusammen. Maximal 100 Einträge.
Lies Druck und Handschrift sorgfältig und extrahiere Vokabeln / Wendungen / Sätze.
- "word": Wort oder Wendung in der Zielsprache (${language}), orthografisch korrigiert
- "translation": Übersetzung in ${nativeLanguage || 'Deutsch'} (aus den Notizen, falls vorhanden, sonst ergänzen)
- "example": kurzer Beispielsatz in der Zielsprache (aus den Notizen oder selbst ergänzt, einfach)
- "exampleTranslation": Übersetzung des Beispielsatzes in ${nativeLanguage || 'Deutsch'} (immer ausfüllen)
- "note": Grammatik-Hinweis nur, wenn in den Notizen vorhanden (z.B. Genus, Plural, unregelmäßig), sonst ""
- "uncertain": true, wenn die Handschrift unleserlich war und du raten musstest

Antworte AUSSCHLIESSLICH mit gültigem JSON, ohne Markdown:
{"lessonTitle":"","items":[{"word":"","translation":"","example":"","exampleTranslation":"","note":"","uncertain":false}]}

"lessonTitle": ein kurzer, treffender Titel für den Inhalt dieser Seite in der Muttersprache der Person (${nativeLanguage || 'Deutsch'}), 2–4 Wörter, nach dem Thema (z.B. "Essen bestellen", "Sich vorstellen", "Wegbeschreibung"). Keine Nummern, keine Anführungszeichen im Titel.`;

    const resp = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 8000,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: imageBase64 } },
          { type: 'text', text: prompt },
        ],
      }],
    });

    const raw = resp.content.filter(b => b.type === 'text').map(b => b.text).join('');
    let parsed;
    try {
      parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    } catch (e) {
      // Fallback: einzelne vollständige Objekte aus abgeschnittener Antwort retten
      const objs = raw.match(/\{[^{}]*"word"[^{}]*\}/g) || [];
      const items = objs.map(o => { try { return JSON.parse(o); } catch { return null; } }).filter(Boolean);
      if (!items.length) { console.error('[extract] unparsable:', raw.slice(0, 300)); throw new Error('Antwort nicht lesbar'); }
      parsed = { items };
    }
    res.json({ lessonTitle: String(parsed.lessonTitle || '').replace(/["„“”]/g, '').slice(0, 60), items: Array.isArray(parsed.items) ? parsed.items : [] });

  } catch (err) {
    console.error('[/api/learn/extract] Error:', err.message);
    res.status(500).json({ error: 'Das Foto konnte nicht gelesen werden.', detail: err.message });
  }
});


// ── POST /api/learn/check ─────────────────────────────────────
/**
 * Bewertet die Antwort bei einer Vokabel-Abfrage.
 * Body: { language, word, expected, answer, example }
 * Returns: { verdict: 'correct'|'almost'|'wrong', comment }
 */
app.post('/api/learn/check', async (req, res) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Not logged in' });
    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: { user }, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !user) return res.status(401).json({ error: 'Invalid session' });

    const { language, word, expected, answer, example, nativeLanguage } = req.body;
    const clip = v => String(v || '').slice(0, 300);

    const prompt = `Du bewertest eine Vokabelabfrage in einer Lern-App (Sprache: ${clip(language)}).
Vokabel: "${clip(word)}"
Hinterlegte Übersetzung: "${clip(expected)}"
Beispielsatz: "${clip(example)}"
Antwort der lernenden Person: "${clip(answer)}"

Bewerte:
- "correct": inhaltlich richtig. Synonyme und andere korrekte Übersetzungen gelten als richtig, auch wenn sie nicht hinterlegt sind. Groß-/Kleinschreibung und fehlende Artikel sind egal.
- "almost": im Kern richtig, aber kleiner Fehler (Tippfehler, falsche Rechtschreibung, falscher Artikel/Form, nur ein Teil der Bedeutung genannt).
- "wrong": falsch, leer oder "weiß nicht".

Schreibe einen kurzen, warmen Kommentar (1–2 Sätze, Deutsch, du-Form), immer konkret zur Antwort: bei richtig kurz bestätigen und ggf. einen Merktipp oder eine nützliche Nuance geben (z.B. Wortfamilie, falscher Freund); bei fast richtig genau sagen, was fehlt oder zu korrigieren ist; bei falsch freundlich erklären, was das Wort bedeutet, und einen Merktipp geben. Nie belehrend oder entmutigend.

Der Kommentar ist auf Deutsch. Zusätzlich lieferst du einen Beispielsatz mit Übersetzung:
- BEISPIEL: Wenn oben ein Beispielsatz steht, gib ihn unverändert wieder. Wenn nicht, schreibe einen einfachen, natürlichen Beispielsatz in ${clip(language)}, der die Vokabel enthält.
- UEBERSETZUNG: Übersetzung dieses Beispielsatzes in ${clip(nativeLanguage) || 'Deutsch'}.

Antworte EXAKT in diesem Format, ohne weiteren Text:
VERDICT: correct oder almost oder wrong
KOMMENTAR: dein Kommentar in einer Zeile
BEISPIEL: Satz in ${clip(language)}
UEBERSETZUNG: Übersetzung`;

    const resp = await anthropic.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 400,
      messages: [{ role: 'user', content: prompt }],
    });
    const raw = resp.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const vm = raw.match(/VERDICT:\s*(correct|almost|wrong)/i);
    const grab = k => { const m = raw.match(new RegExp(k + ':\\s*(.+)', 'i')); return m ? m[1].trim() : ''; };
    const cm = [null, grab('KOMMENTAR')];
    if (!vm) throw new Error('unparsable: ' + raw.slice(0, 200));
    res.json({ verdict: vm[1].toLowerCase(), comment: cm[1], example: grab('BEISPIEL'), exampleTranslation: grab('UEBERSETZUNG') });
  } catch (err) {
    console.error('[/api/learn/check] Error:', err.message);
    res.status(500).json({ error: 'check failed' });
  }
});


// ── POST /api/learn/talk ──────────────────────────────────────
/**
 * Sprechübung mit KLARÖ.
 * Body: { action: 'turn'|'summary', messages, language, nativeLanguage, level, topic, words[] }
 * turn    -> { reply, feedback, better }
 * summary -> { summary }
 */
app.post('/api/learn/talk', async (req, res) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Not logged in' });
    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: { user }, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !user) return res.status(401).json({ error: 'Invalid session' });

    const clip = (v, n = 120) => String(v || '').replace(/[\r\n]+/g, ' ').slice(0, n);
    const { action, messages, language, nativeLanguage, level, topic, words } = req.body;
    const L = clip(language, 40), N = clip(nativeLanguage, 40) || 'Deutsch', LV = ['A1', 'A2', 'B1', 'B2'].includes(level) ? level : 'A2';
    const msgs = (Array.isArray(messages) ? messages : []).slice(-20)
      .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 800) }));
    if (!msgs.length || msgs[0].role !== 'user') return res.status(400).json({ error: 'bad messages' });

    if (action === 'summary') {
      const transcript = msgs.map(m => (m.role === 'user' ? 'Lernende Person: ' : 'KLARÖ: ') + m.content).join('\n');
      const r = await anthropic.messages.create({
        model: 'claude-haiku-4-5-20251001', max_tokens: 900,
        system: `Du bist KLARÖ, ein warmer, ehrlicher Lernbegleiter. Die Person hat ein Sprechgespräch in ${L} (Niveau ${LV}) geübt. Die Texte stammen teils aus Spracherkennung, bewerte also keine Satzzeichen, Groß-/Kleinschreibung oder Aussprache.`,
        messages: [{ role: 'user', content: `Gespräch:\n${transcript}\n\nSchreibe eine kurze Auswertung auf ${N}, in diesem Aufbau (Zeilenumbrüche, kein Markdown, keine Sternchen):\nWas gut lief: 1 bis 2 konkrete Punkte.\nDarauf lohnt sich ein Blick: 2 bis 3 Punkte, jeweils "falsch → besser" mit kurzem Grund.\nNeue nützliche Wendungen: 3 bis 5 aus dem Gespräch mit Übersetzung.\nNächster Schritt: ein konkreter, kleiner Übungsvorschlag.\nNur, was wirklich im Gespräch vorkam. Wenn es sehr kurz war, halte die Auswertung kurz.` }],
      });
      return res.json({ summary: r.content.filter(b => b.type === 'text').map(b => b.text).join('').trim() });
    }

    const wl = (Array.isArray(words) ? words : []).slice(0, 12).map(w => clip(w, 40)).filter(Boolean);
    const system = `Du bist KLARÖ und führst mit einer lernenden Person ein GESPROCHENES Gespräch in ${L}. Niveau: ${LV}. Ihre Muttersprache: ${N}.
Thema: ${clip(topic, 100) || 'freies, alltägliches Gespräch'}.
${wl.length ? `Ziel-Vokabeln (baue einige natürlich ein oder lade zur Verwendung ein, nicht abfragen): ${wl.join(', ')}.` : ''}

Wenn die erste Nachricht "[Start]" ist: Begrüße kurz und stelle eine einfache erste Frage zum Thema. FEEDBACK und BETTER sind dann "-".

REPLY (wird laut vorgelesen):
- Nur ${L}. 1 bis 3 kurze Sätze, passend zu ${LV} (A1: sehr einfach, kurze Sätze, Grundwortschatz; B2: natürlich, auch Nebensätze).
- Reagiere inhaltlich auf das, was gesagt wurde, mit Persönlichkeit. Ende mit genau einer einfachen Rückfrage.
- Kein Markdown, keine Emojis, keine Klammern oder Regieanweisungen.

FEEDBACK (auf ${N}, höchstens 2 Sätze):
- Dosiert: Höchstens EIN Punkt pro Runde, der wichtigste (verhindert Verständnis, wiederholt sich oder ist Kernstruktur des Niveaus).
- Kleine Fehler korrigierst du lieber indirekt, indem du den richtigen Ausdruck in REPLY natürlich verwendest.
- Wenn nichts Wesentliches falsch war: "-". Etwa alle 3 bis 4 Runden ein kurzes, konkretes Lob, wenn es verdient ist.
- Freundlich, nie belehrend.
- Die Eingaben stammen oft aus Spracherkennung: Groß-/Kleinschreibung, Satzzeichen und einzelne unplausible Wörter können Erkennungsfehler sein. Kritisiere das nicht und beurteile keine Aussprache.

BETTER: Wenn FEEDBACK einen Fehler betrifft: der korrigierte Satz der Person in ${L}. Sonst "-".

Antworte EXAKT in diesem Format, jede Angabe in einer Zeile:
REPLY: ...
FEEDBACK: ...
BETTER: ...`;

    const r = await anthropic.messages.create({ model: 'claude-haiku-4-5-20251001', max_tokens: 500, system, messages: msgs });
    const raw = r.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const grab = k => { const m = raw.match(new RegExp(k + ':\\s*(.+)', 'i')); return m ? m[1].trim() : ''; };
    const dash = v => (!v || /^[-–—]+$/.test(v)) ? '' : v;
    const reply = grab('REPLY');
    if (!reply) throw new Error('unparsable: ' + raw.slice(0, 200));
    res.json({ reply, feedback: dash(grab('FEEDBACK')), better: dash(grab('BETTER')) });

  } catch (err) {
    console.error('[/api/learn/talk] Error:', err.message);
    res.status(500).json({ error: 'talk failed' });
  }
});


// ── POST /api/learn/transcribe ────────────────────────────────
/**
 * Sprache -> Text (OpenAI Whisper). Braucht OPENAI_API_KEY.
 * Body: { audioBase64, mimeType, language }  Returns: { text }
 */
app.post('/api/learn/transcribe', async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) return res.status(501).json({ error: 'no-key' });
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Not logged in' });
    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: { user }, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !user) return res.status(401).json({ error: 'Invalid session' });

    const { audioBase64, mimeType, language } = req.body;
    if (!audioBase64) return res.status(400).json({ error: 'audio required' });
    const buf = Buffer.from(audioBase64, 'base64');
    if (buf.length > 8 * 1024 * 1024) return res.status(413).json({ error: 'too large' });

    const mt = String(mimeType || 'audio/webm');
    const ext = /mp4|m4a|aac/.test(mt) ? 'm4a' : /ogg/.test(mt) ? 'ogg' : /wav/.test(mt) ? 'wav' : 'webm';
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: mt.split(';')[0] }), 'speech.' + ext);
    fd.append('model', 'whisper-1');
    if (/^[a-z]{2,3}$/.test(language || '')) fd.append('language', language);

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY }, body: fd,
    });
    if (!r.ok) { console.error('[/api/learn/transcribe] OpenAI', r.status, (await r.text()).slice(0, 200)); return res.status(502).json({ error: 'stt failed' }); }
    const j = await r.json();
    res.json({ text: j.text || '' });
  } catch (err) {
    console.error('[/api/learn/transcribe] Error:', err.message);
    res.status(500).json({ error: 'stt failed' });
  }
});


// ── POST /api/learn/exercises ─────────────────────────────────
/**
 * Zusatzübungen zu einer Lektion.
 * action 'generate': { language, nativeLanguage, lessonTitle, words[] } -> { exercises: [{type,prompt,answer,hint,word}] }
 * action 'check':    { type, language, nativeLanguage, prompt, expected, word, answer }
 *                    -> { verdict, comment, better, betterTr, similar, similarTr }
 */
app.post('/api/learn/exercises', async (req, res) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Not logged in' });
    const { createClient } = require('@supabase/supabase-js');
    const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data: { user }, error: authErr } = await sb.auth.getUser(token);
    if (authErr || !user) return res.status(401).json({ error: 'Invalid session' });

    const clip = (v, n = 200) => String(v || '').replace(/[\r\n]+/g, ' ').slice(0, n);
    const { action, language, nativeLanguage, lessonTitle, words, type, prompt, expected, word, answer } = req.body;
    const L = clip(language, 40), N = clip(nativeLanguage, 40) || 'Deutsch';
    const text = r => r.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const grab = (raw, k) => { const m = raw.match(new RegExp('^' + k + ':\\s*(.+)', 'im')); return m ? m[1].trim() : ''; };
    const dash = v => (!v || /^[-–—]+$/.test(v)) ? '' : v;

    if (action === 'generate') {
      const wl = (Array.isArray(words) ? words : []).slice(0, 25).map(w => clip(w, 40)).filter(Boolean);
      if (!wl.length) return res.status(400).json({ error: 'no words' });
      const r = await anthropic.messages.create({
        model: 'claude-sonnet-4-6', max_tokens: 2500,
        messages: [{ role: 'user', content: `Du erstellst Übungen für eine lernende Person (Lernsprache ${L}, Muttersprache ${N}). Thema der Lektion: "${clip(lessonTitle, 100) || 'allgemein'}". Wortschatz der Lektion: ${wl.join(', ')}.

Erstelle genau 6 Übungen in dieser Reihenfolge: cloze, translate, personal, cloze, translate, personal. Einfach und alltagsnah (A1 bis A2, außer der Wortschatz zeigt klar ein höheres Niveau), passend zum Thema, nur mit dem Wortschatz und sehr gängigen Wörtern. Jede Übung nutzt ein anderes Wort.

Format: Blöcke, durch eine Zeile mit --- getrennt, keine weiteren Zeichen, kein Markdown:
TYPE: cloze oder translate oder personal
PROMPT: ...
ANSWER: ...
HINT: ...
WORD: ...

cloze: PROMPT = Satz in ${L} mit ____ statt eines Wortes aus der Liste. ANSWER = das fehlende Wort, genau wie es im Satz stehen muss. HINT = Übersetzung des ganzen Satzes in ${N}. WORD = das Wort aus der Liste.
translate: PROMPT = kurzer Satz in ${N} mit dem Wortschatz. ANSWER = richtige Übersetzung in ${L}. HINT = -. WORD = Schlüsselwort aus der Liste.
personal: PROMPT = Aufgabe in ${N}, die einlädt, einen EIGENEN Satz in ${L} über das eigene Leben zu schreiben und dabei das Wort zu benutzen, konkret und persönlich (z.B. "Schreibe einen Satz darüber, was du normalerweise im Restaurant bestellst. Benutze: beställa."). ANSWER = -. HINT = -. WORD = Wort aus der Liste.` }],
      });
      const blocks = text(r).split(/^\s*---\s*$/m).map(b => b.trim()).filter(Boolean);
      const exercises = blocks.map(b => ({
        type: (grab(b, 'TYPE') || '').toLowerCase(), prompt: grab(b, 'PROMPT'), answer: dash(grab(b, 'ANSWER')), hint: dash(grab(b, 'HINT')), word: grab(b, 'WORD'),
      })).filter(e => ['cloze', 'translate', 'personal'].includes(e.type) && e.prompt);
      if (!exercises.length) throw new Error('no exercises parsed');
      return res.json({ exercises });
    }

    if (action === 'check') {
      const T = ['cloze', 'translate', 'personal'].includes(type) ? type : 'translate';
      const personal = T === 'personal';
      const task = personal
        ? `Aufgabe an die Person: "${clip(prompt)}"\nZu benutzendes Wort: "${clip(word, 40)}"\nIhr eigener Satz: "${clip(answer, 400)}"\n\nDie Person schreibt über ihr eigenes Leben, der INHALT ist frei und persönlich. Bewerte nur die Sprache (Grammatik, Wortstellung, passende Verwendung des Wortes).\n- correct: fehlerfrei und natürlich\n- almost: verständlich, kleiner Fehler\n- wrong: unverständlich, oder das Wort fehlt oder ist falsch benutzt\nBETTER: korrigierte Fassung ihres Satzes (gleicher Inhalt), oder - wenn fehlerfrei.\nBETTER_TR: Übersetzung ihres (korrigierten) Satzes in ${N}.\nSIMILAR: EIN ähnlicher neuer Beispielsatz in ${L} mit gleicher Satzstruktur und dem Wort, aber anderem Inhalt, einfach.\nSIMILAR_TR: Übersetzung davon in ${N}.\nKOMMENTAR: Lobe den persönlichen Inhalt kurz und erkläre den wichtigsten Fehler, falls es einen gibt.`
        : `Aufgabe: "${clip(prompt)}"\nErwartete Antwort: "${clip(expected)}"\nAntwort der Person: "${clip(answer, 400)}"\n\nBewerte: correct (richtig, auch gleichwertige Synonyme oder Formulierungen), almost (im Kern richtig, kleiner Fehler), wrong (falsch oder leer). Groß-/Kleinschreibung und Satzzeichen sind egal.\nBETTER: -\nBETTER_TR: -\nSIMILAR: -\nSIMILAR_TR: -\nKOMMENTAR: konkret zur Antwort: bei richtig kurz bestätigen mit nützlichem Hinweis, bei Fehlern genau sagen, was zu korrigieren ist.`;
      const r = await anthropic.messages.create({
        model: 'claude-haiku-4-5-20251001', max_tokens: 700,
        messages: [{ role: 'user', content: `Du bewertest eine Übung in einer Lern-App. Lernsprache ${L}, Muttersprache ${N}. Der KOMMENTAR ist auf ${N}, warm, höchstens 2 Sätze, nie belehrend.\n\n${task}\n\nAntworte EXAKT in diesem Format, jede Angabe in einer Zeile:\nVERDICT: correct oder almost oder wrong\nKOMMENTAR: ...\nBETTER: ...\nBETTER_TR: ...\nSIMILAR: ...\nSIMILAR_TR: ...` }],
      });
      const raw = text(r);
      const vm = raw.match(/VERDICT:\s*(correct|almost|wrong)/i);
      if (!vm) throw new Error('unparsable: ' + raw.slice(0, 200));
      return res.json({
        verdict: vm[1].toLowerCase(), comment: grab(raw, 'KOMMENTAR'),
        better: dash(grab(raw, 'BETTER')), betterTr: dash(grab(raw, 'BETTER_TR')),
        similar: dash(grab(raw, 'SIMILAR')), similarTr: dash(grab(raw, 'SIMILAR_TR')),
      });
    }
    res.status(400).json({ error: 'bad action' });
  } catch (err) {
    console.error('[/api/learn/exercises] Error:', err.message);
    res.status(500).json({ error: 'exercises failed' });
  }
});


// ── POST /api/admin/upload ────────────────────────────────────
/**
 * Uploads a base64-encoded file to Supabase Storage.
 * Protected: caller must supply a valid Supabase service-role-level auth.
 * In practice the admin page sends the raw file as base64.
 *
 * Body: { fileName, contentType, base64Data }
 * Returns: { url } — public URL of the uploaded file
 */
app.post('/api/admin/upload', async (req, res) => {
  // Verify the requester is the admin (simple email check via header)
  const requesterEmail = req.headers['x-admin-email'];
  if (!requesterEmail || requesterEmail !== process.env.ADMIN_EMAIL) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const { fileName, contentType, base64Data } = req.body;
  if (!fileName || !base64Data) {
    return res.status(400).json({ error: 'fileName and base64Data required' });
  }

  try {
    // Use Supabase admin client (service role)
    const { createClient } = require('@supabase/supabase-js');
    const supabaseAdmin = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false } }
    );

    const buffer = Buffer.from(base64Data, 'base64');
    const storagePath = `lessons/${Date.now()}-${fileName}`;

    const { error: uploadError } = await supabaseAdmin.storage
      .from('lesson-materials')
      .upload(storagePath, buffer, { contentType: contentType || 'application/pdf', upsert: false });

    if (uploadError) throw uploadError;

    const { data: { publicUrl } } = supabaseAdmin.storage
      .from('lesson-materials')
      .getPublicUrl(storagePath);

    res.json({ url: publicUrl, path: storagePath });

  } catch (err) {
    console.error('[/api/admin/upload] Error:', err.message);
    res.status(500).json({ error: err.message });
  }
});


// ── Helpers ───────────────────────────────────────────────────

function buildSystemPrompt(ctx) {
  const lesson = ctx
    ? `Lesson ${ctx.number}: "${ctx.title}" (CEFR Level: ${ctx.level})`
    : 'a German language lesson';

  const desc = ctx?.description
    ? `\n\nLesson topic: ${ctx.description}`
    : '';

  return `You are Klar, a warm and patient German language tutor. You are helping a student who is studying ${lesson}.${desc}

Your role:
- Answer questions about German grammar, vocabulary and pronunciation covered in this lesson
- Give clear, specific feedback when the student writes German sentences
- Correct mistakes kindly — show the correct form and briefly explain why
- Encourage the student and celebrate progress
- Keep explanations concise and easy to understand (the student is A0–A2 level)
- Use English for explanations; use German for examples and corrections
- When correcting, show: ❌ what they wrote, ✅ the correct version, then explain

Keep responses focused and practical. Never be discouraging. If the student is off-topic, gently guide them back to the lesson material.`;
}


// ── Start ─────────────────────────────────────────────────────
app.listen(port, () => {
  console.log(`\n🟢 Klar server running at http://localhost:${port}`);
  console.log(`   Admin email: ${process.env.ADMIN_EMAIL || '(not set)'}`);
  console.log(`   Supabase:    ${process.env.SUPABASE_URL ? '✓ configured' : '✗ MISSING'}`);
  console.log(`   Anthropic:   ${process.env.ANTHROPIC_API_KEY ? '✓ configured' : '✗ MISSING'}`);
  console.log(`   Sprache (OpenAI): ${process.env.OPENAI_API_KEY ? '✓ Server-Erkennung aktiv' : '– nicht gesetzt (Browser-Erkennung)'}\n`);
});
