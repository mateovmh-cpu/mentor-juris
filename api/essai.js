// Mode essai : avec le code d'essai, crée un compte jetable (sans e-mail réel ni mot de passe à retenir)
// et renvoie directement une session. Les limites de la bêta s'appliquent à ce compte comme aux autres.
// Code : variable GUEST_CODE sur Vercel, ou à défaut ACCESS_CODE (le code d'invitation).
const crypto = require("crypto");
const { LIMITS, takeCommun } = require("../lib/beta");
const SB_URL = process.env.SUPABASE_URL || "https://quszlzddqwhmnrjihded.supabase.co";
const SB_PUBLIC = process.env.SUPABASE_PUBLISHABLE_KEY || "sb_publishable_WdcG0rZi3lTWrmjq3dyS2A_bf7R0y2c";

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const expected = process.env.GUEST_CODE || process.env.ACCESS_CODE;
  const code = String((req.body || {}).code || "").trim();
  if (!expected || !code || code !== expected) return res.status(401).json({ error: "bad_code" });
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return res.status(500).json({ error: "server" });

  if (!(await takeCommun("essai", LIMITS.essaisPerDay))) return res.status(429).json({ error: "essai_plein" });

  // example.com est un domaine réservé : aucun e-mail ne peut partir vers ces adresses.
  const email = `essai-${crypto.randomBytes(6).toString("hex")}@example.com`;
  const password = crypto.randomBytes(24).toString("base64url");
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;

  try {
    const r = await fetch(SB_URL + "/auth/v1/admin/users", {
      method: "POST", headers,
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { essai: true } })
    });
    if (!r.ok) {
      console.error("Essai: création", r.status, (await r.text().catch(() => "")).slice(0, 200));
      return res.status(502).json({ error: "upstream" });
    }
    const s = await fetch(SB_URL + "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { apikey: SB_PUBLIC, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    if (!s.ok) {
      console.error("Essai: session", s.status);
      return res.status(502).json({ error: "upstream" });
    }
    const d = await s.json();
    return res.status(200).json({
      access_token: d.access_token, refresh_token: d.refresh_token,
      expires_in: d.expires_in, expires_at: d.expires_at,
      user: d.user ? { id: d.user.id, email: d.user.email } : null
    });
  } catch (e) {
    console.error("Essai", e && e.message);
    return res.status(500).json({ error: "server" });
  }
};
