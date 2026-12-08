// Le coach : consigne du jour et quiz de calibrage.
// Une génération par compte, par jour et par cours (consigne), une seule par cours (quiz), modèle rapide.
// Quand rien ne peut être généré (plafond, erreur, réponse non conforme), renvoie { fallback: true } :
// l'app affiche alors la consigne en cache ou une consigne de repli, jamais un écran d'erreur.
const { checkUser, parisDay, usageGet, usageSet, courseAllowed, callClaude } = require("../lib/beta");

const MODEL = "claude-haiku-5-5";
const str = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");

const SYSTEM = `Tu es le Professeur Marlowe, coach d'un étudiant français en droit, jusqu'à son partiel.
Ton : strict, sec, jamais encourageant. Tu tutoies. Chaque phrase fait 12 mots au plus, à l'impératif.
Interdits : « super », « bravo », « n'hésite pas », les compliments, les points d'exclamation, les emoji.
Tu ne cites jamais un article, un considérant, un numéro de paragraphe ou un arrêt qui ne figure pas mot pour mot dans le cours fourni. Dans le doute, nomme la partie du cours, pas la référence.
Réponds uniquement avec du JSON valide, sans texte autour. Dans les chaînes, cite avec « » et jamais avec le guillemet droit.`;

function parseJson(text) {
  const s = String(text || "").trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/, "");
  try { return JSON.parse(s); } catch {}
  const a = s.search(/[\[{]/), b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch {} }
  return null;
}

// Ton : pas de point d'exclamation, pas de formule interdite.
const BANNED = /\b(super|bravo|félicitations|génial|excellent)\b|n['’]h[ée]site/i;
function tone(s) {
  const t = String(s || "").replace(/!+/g, ".").replace(/\.\.+/g, ".").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "").trim();
  return BANNED.test(t) ? null : t;
}
// Toute référence numérotée (article, considérant, paragraphe) doit figurer dans le cours collé.
const REF = /\b(?:art(?:icle)?s?\.?\s*(?:[LRD]\.?\s*)?(\d+(?:[-‑.]\d+)*)|consid[ée]rants?\s*(?:n[°o]\s*)?(\d+))|(?:§|\bparagraphes?)\s*(\d+)/gi;
function refsOk(s, notes) {
  for (const m of String(s || "").matchAll(REF)) {
    const n = (m[1] || m[2] || m[3] || "").replace(/‑/g, "-");
    if (!n) continue;
    const esc = n.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
    if (!new RegExp("(^|[^\\d])" + esc + "($|[^\\d])").test(notes)) return false;
  }
  return true;
}
const clean = (s, notes, n) => { const t = tone(str(s, n)); return t && refsOk(t, notes) ? t : null; };

function taskPrompt(b, notes) {
  const today = parisDay();
  const left = isIso(b.partiel) ? Math.round((Date.parse(b.partiel) - Date.parse(today)) / 864e5) : null;
  const c = b.calib && typeof b.calib === "object" ? b.calib : null;
  const wrong = c && Array.isArray(c.wrong) ? c.wrong.slice(0, 5).map((w) => str(w, 80)).filter(Boolean) : [];
  return `Matière : ${str(b.course, 60)}. Niveau : ${str(b.niveau, 20) || "non précisé"}.
Partiel : ${left === null ? "date inconnue" : left <= 0 ? "aujourd'hui" : `dans ${left} jours`}.
Jours manqués récemment : ${Math.max(0, Math.min(60, Number(b.missed) || 0))}.
Quiz de calibrage : ${c && Number.isFinite(c.score) ? `${c.score}/${c.total || 5}` : "non passé"}.${wrong.length ? ` Points ratés : ${wrong.join(" ; ")}.` : ""}
Consigne d'hier (ne la répète pas) : ${str(b.previous, 200) || "aucune"}.

Donne UNE consigne de travail pour aujourd'hui, sur une partie précise de ce cours, qu'il fera sans aide.
Priorise les points ratés au quiz, puis ce qui tombe le plus souvent au partiel. Si des jours sont manqués, alourdis un peu la consigne.
Réponds en JSON : {"consigne":"2 ou 3 phrases, action précise et vérifiable","courte":"la même tâche en une phrase de 8 mots au plus","duree":40,"correction":["ce qu'il devait retrouver, ligne 1","ligne 2","ligne 3"]}
"duree" : minutes, entre 15 et 90. "correction" : 3 lignes au plus, chacune tirée du cours, 15 mots au plus.

COURS :
${notes}`;
}

function quizPrompt(b, notes) {
  return `Matière : ${str(b.course, 60)}.
Rédige exactement 5 questions de calibrage à choix unique sur ce cours, pour mesurer ce que l'étudiant maîtrise déjà.
4 propositions par question, une seule exacte. Couvre 5 parties différentes du cours. Questions courtes, sans piège de formulation.
Ne pose aucune question dont la réponse n'est pas dans le cours.
Réponds en JSON : [{"chapitre":"partie du cours, 6 mots au plus","question":"...","choix":["...","...","...","..."],"bonne":0}]

COURS :
${notes}`;
}

function checkTask(raw, notes) {
  if (!raw || typeof raw !== "object") return null;
  const consigne = clean(raw.consigne, notes, 400);
  const courte = clean(raw.courte, notes, 120);
  if (!consigne || consigne.length < 12 || !courte) return null;
  const correction = (Array.isArray(raw.correction) ? raw.correction : []).slice(0, 3).map((l) => clean(l, notes, 160)).filter(Boolean);
  const d = Math.round(Number(raw.duree));
  return { consigne, courte, duree: Number.isFinite(d) ? Math.min(90, Math.max(15, d)) : 30, correction };
}

function checkQuiz(raw, notes) {
  const arr = Array.isArray(raw) ? raw : raw && Array.isArray(raw.questions) ? raw.questions : [];
  const out = [];
  for (const x of arr) {
    if (!x || !Array.isArray(x.choix) || x.choix.length !== 4) continue;
    const bonne = Number(x.bonne);
    if (!Number.isInteger(bonne) || bonne < 0 || bonne > 3) continue;
    const q = clean(x.question, notes, 300);
    const choix = x.choix.map((c) => clean(c, notes, 200));
    if (!q || choix.some((c) => !c) || new Set(choix.map((c) => c.toLowerCase())).size < 4) continue;
    out.push({ chapitre: str(x.chapitre, 60) || "Divers", q, choix, bonne });
    if (out.length === 5) break;
  }
  return out.length >= 3 ? out : null;
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const user = await checkUser(token);
  if (!user) return res.status(401).json({ error: "auth" });

  const b = req.body || {};
  const action = b.action;
  const course = str(b.course, 60);
  const notes = String(b.notes || "").slice(0, 12000);
  if (!["task", "quiz"].includes(action) || !course || notes.trim().length < 40) return res.status(400).json({ error: "bad_request" });

  if (!(await courseAllowed(user.id, course))) return res.status(200).json({ limited: "courses" });

  const day = action === "task" ? parisDay() : "-";
  const row = await usageGet(user.id, day, action, course);
  if (row && row.payload) return res.status(200).json({ ...row.payload, cached: true });
  // Le quiz a droit à deux essais par cours ; la consigne à un seul par jour.
  if (row && row.n >= (action === "quiz" ? 2 : 1)) return res.status(200).json({ fallback: true, cached: true });

  const out = await callClaude({
    model: MODEL, system: SYSTEM, fast: true,
    maxTokens: action === "task" ? 700 : 1600,
    prompt: action === "task" ? taskPrompt(b, notes) : quizPrompt(b, notes)
  });
  if (out.error === "budget") return res.status(200).json({ fallback: true, reason: "budget" });
  // Erreur réseau ou API : rien n'a été facturé, on ne compte pas la tentative.
  if (out.error) return res.status(200).json({ fallback: true });

  let payload = null;
  const raw = parseJson(out.text);
  if (action === "task") { const t = checkTask(raw, notes); if (t) payload = { task: t }; }
  else { const q = checkQuiz(raw, notes); if (q) payload = { questions: q }; }
  if (!payload) console.error("coach: réponse non conforme", action, String(out.text || "").slice(0, 200));
  // Toute réponse reçue compte (la limite protège le budget), qu'elle soit conforme ou non.
  await usageSet(user.id, day, action, course, (row ? row.n : 0) + 1, payload);
  return res.status(200).json(payload || { fallback: true });
};
