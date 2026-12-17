const { checkUser, takeAsk, callClaude } = require("../lib/beta");

function cleanJson(raw) {
  let s = String(raw || "").trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/, "");
  const a = s.search(/[\[{]/);
  const b = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  if (a < 0 || b <= a) return null;
  s = s.slice(a, b + 1);
  let out = "", inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) { out += ch; esc = false; }
      else if (ch === "\\") { out += ch; esc = true; }
      else if (ch === '"') { out += ch; inStr = false; }
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "";
      else if (ch === "\t") out += "\\t";
      else out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  try { return JSON.stringify(JSON.parse(out)); } catch { return null; }
}

// Ton de chaque coach (le fond juridique reste le même pour tous).
const STYLES = {
  marlowe: "Style : strict et sec, jamais encourageant, à l'impératif. 12 mots au plus par phrase. Jamais « super », « bravo » ni « n'hésite pas ». Aucun point d'exclamation.",
  ines: "Style : calme et encourageant, à partir d'un fait réel du travail de l'étudiant, jamais d'un fait supposé. Explique le pourquoi en une phrase. Tutoie. 15 mots au plus par phrase. Aucun point d'exclamation.",
  victor: "Style : rapide. Présente chaque consigne comme un défi chronométré. Tutoie. Phrases très courtes. Un point d'exclamation au plus par message."
};
const EXACT = "Le contenu juridique doit rester exact. Ne cite aucun article ni considérant que tu ne peux pas vérifier dans le cours collé.";
const styleFor = (id) => (STYLES[id] ? "\n" + STYLES[id] + " " + EXACT : "");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });

  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const user = await checkUser(token);
  if (!user) return res.status(401).json({ error: "auth" });
  const { prompt, mode, kind } = req.body || {};
  const textMode = mode === "text";
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 20000)
    return res.status(400).json({ error: "prompt_too_large" });
  // Questions au coach : 5 par jour et par compte.
  if (kind === "ask" && !(await takeAsk(user.id))) return res.status(429).json({ error: "beta_limit" });

  const style = styleFor(typeof req.body.coach === "string" ? req.body.coach : "");
  const model = ["claude-sonnet-5-5", "claude-haiku-5-5"].includes(req.body.model) ? req.body.model : "claude-sonnet-5-5";
  // Mode texte : le modèle peut réfléchir avant d'écrire ; avec 900 jetons, la réflexion pouvait tout consommer
  // et la réponse revenait vide (« Échec de la génération »). Haiku répond sans réflexion, Sonnet a plus de place.
  const out = await callClaude({
    model,
    fast: model === "claude-haiku-5-5",
    maxTokens: textMode ? (model === "claude-haiku-5-5" ? 900 : 3000) : 4000,
    system: textMode
      ? "Tu es le mentor d'un étudiant en droit français. Réponds en français, en texte simple (pas de titres, pas de tableaux, pas de JSON), de façon claire et précise, en 220 mots maximum. Appuie-toi sur la règle de droit, l'article ou l'arrêt qui la pose. Ne cite jamais un arrêt ou un article dont tu n'es pas certain : écris « à vérifier »." + style
      : "Tu es l'assistant pédagogique d'une application pour étudiants en droit français. Suis exactement le format de réponse demandé. Quand on te demande du JSON : réponds uniquement avec le JSON, sans balises de code ni texte autour ; dans les chaînes, n'utilise jamais le guillemet droit \" (cite avec « ») et n'insère aucun retour à la ligne. Ne cite jamais un arrêt ou un article dont tu n'es pas certain : écris « à vérifier »." + style,
    prompt
  });
  if (out.error === "budget") return res.status(429).json({ error: "budget" });
  if (out.error === "upstream") return res.status(out.status === 429 ? 429 : 502).json({ error: "upstream", status: out.status, detail: out.type || "" });
  if (out.error) return res.status(500).json({ error: "server" });
  const text = out.text || "";
  if (textMode) {
    if (!text.trim()) { console.error("Texte vide", model, out.stop); return res.status(502).json({ error: "empty", detail: "réponse vide (" + (out.stop || "?") + ")" }); }
    return res.status(200).json({ text: text.trim() });
  }
  const clean = cleanJson(text);
  if (clean === null) {
    console.error("JSON invalide", out.stop, text.length, "DEBUT:", text.slice(0, 150), "FIN:", text.slice(-150));
  }
  return res.status(200).json({ text: clean !== null ? clean : text });
};
