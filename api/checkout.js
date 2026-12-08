// Redirige vers le lien de paiement Whop du plan choisi. Les liens sont dans les variables d'environnement Vercel :
// WHOP_CHECKOUT_ANNUEL et WHOP_CHECKOUT_MENSUEL. Bac à sable seulement : un lien hors sandbox.whop.com est refusé
// tant que WHOP_MODE ne vaut pas "live".
const LINKS = { annuel: "WHOP_CHECKOUT_ANNUEL", mensuel: "WHOP_CHECKOUT_MENSUEL" };

module.exports = function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "method" });
  const plan = String((req.query || {}).plan || "");
  const name = LINKS[plan];
  if (!name) return res.status(400).json({ error: "plan" });
  let url;
  try { url = new URL(process.env[name] || ""); } catch { return res.status(404).json({ error: "indisponible" }); }
  const live = process.env.WHOP_MODE === "live";
  const okHost = live ? /(^|\.)whop\.com$/.test(url.hostname) : url.hostname === "sandbox.whop.com";
  if (url.protocol !== "https:" || !okHost) return res.status(404).json({ error: "indisponible" });
  res.setHeader("Cache-Control", "no-store");
  res.statusCode = 302;
  res.setHeader("Location", url.toString());
  return res.end();
};
