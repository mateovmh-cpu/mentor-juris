// Photo d'une page de cours → texte. Une photo par appel, modèle rapide.
// L'image n'est jamais enregistrée ni journalisée : seul le texte est renvoyé.
// Limites de la bêta : 10 photos par jour et par compte, plafond d'API mensuel.
const { LIMITS, checkUser, parisDay, usageGet, usageSet, callClaude } = require("../lib/beta");

const MODEL = "claude-haiku-5-5";
const PROMPT = "Transcris fidèlement le texte de cette page de cours, rien d'autre, aucun ajout.";
const SYSTEM = "Tu transcris des photos de pages de cours de droit. Réponds uniquement avec le texte de la page, dans l'ordre de lecture, sans commentaire ni mise en forme ajoutée. Si la page est illisible ou ne contient pas de texte, réponds uniquement : ILLISIBLE";
const MAX_B64 = 3 * 1024 * 1024; // ~2,2 Mo de JPEG ; une photo de 1 600 px en qualité 0,7 pèse bien moins.

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const user = await checkUser(token);
  if (!user) return res.status(401).json({ error: "auth" });

  const image = (req.body || {}).image;
  if (typeof image !== "string" || image.length < 100 || image.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(image))
    return res.status(400).json({ error: "illisible" });

  const day = parisDay();
  const row = await usageGet(user.id, day, "photo", "");
  const n = row ? row.n : 0;
  if (row !== undefined && n >= LIMITS.photosPerDay) return res.status(429).json({ error: "beta_limit" });

  const out = await callClaude({ model: MODEL, system: SYSTEM, prompt: PROMPT, images: [image], maxTokens: 2500, fast: true });
  if (out.error === "budget") return res.status(429).json({ error: "budget" });
  // Erreur réseau ou API : rien n'a été facturé, la photo n'est pas comptée.
  if (out.error) return res.status(502).json({ error: "illisible" });
  if (row !== undefined) await usageSet(user.id, day, "photo", "", n + 1);

  const text = String(out.text || "").trim();
  if (text.length < 20 || /^ILLISIBLE\.?$/i.test(text)) return res.status(200).json({ error: "illisible" });
  return res.status(200).json({ text });
};
