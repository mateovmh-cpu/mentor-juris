// Webhook Whop : payment.succeeded → abonnement actif pour le compte qui a le même e-mail.
// Signature « Standard Webhooks » : HMAC-SHA256 de "{webhook-id}.{webhook-timestamp}.{corps brut}",
// clé = le secret ws_... tel quel (octets UTF-8), résultat en base64, en-tête "v1,<signature>".
// Ne journalise jamais l'e-mail, le montant ni aucune donnée de paiement.
const SB_URL = process.env.SUPABASE_URL || "https://quszlzddqwhmnrjihded.supabase.co";
const TOLERANCE_S = 300;

// Corps brut, octet pour octet : un corps déjà relu en JSON ne garde pas la signature.
// Le flux est lu avant tout accès à req.body (qui, sur Vercel, déclenche l'analyse JSON).
async function rawBody(req) {
  const chunks = [];
  try { for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c); } catch {}
  if (chunks.length) return Buffer.concat(chunks).toString("utf8");
  const b = req.body;
  if (typeof b === "string") return b;
  if (b && Buffer.isBuffer(b)) return b.toString("utf8");
  return "";
}

function header(req, name) {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : String(v || "");
}

async function sign(secret, content) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(content)));
  let bin = "";
  for (const b of mac) bin += String.fromCharCode(b);
  return btoa(bin);
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

async function verify(req, body, secret, now = Date.now()) {
  const id = header(req, "webhook-id"), ts = header(req, "webhook-timestamp"), sig = header(req, "webhook-signature");
  if (!id || !/^\d+$/.test(ts) || !sig) return false;
  if (Math.abs(now / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const expected = await sign(secret, `${id}.${ts}.${body}`);
  // L'en-tête peut contenir plusieurs signatures séparées par des espaces.
  return sig.split(" ").some((p) => { const [v, s] = p.split(","); return v === "v1" && !!s && sameText(s, expected); });
}

async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const secret = process.env.WHOP_WEBHOOK_SECRET;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || !key) { console.error("whop-webhook: configuration manquante"); return res.status(500).json({ error: "config" }); }

  const body = await rawBody(req);
  if (!(await verify(req, body, secret))) return res.status(401).json({ error: "signature" });

  let ev;
  try { ev = JSON.parse(body); } catch { return res.status(400).json({ error: "json" }); }
  if (!ev || ev.type !== "payment.succeeded") return res.status(200).json({ ok: true, result: "ignored" });

  const p = ev.data || {};
  const email = typeof p.customer_email === "string" ? p.customer_email : "";
  if (!email) { console.warn("whop-webhook: paiement sans e-mail"); return res.status(200).json({ ok: true, result: "no_email" }); }

  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;
  let r;
  try {
    r = await fetch(SB_URL + "/rest/v1/rpc/whop_payment_succeeded", {
      method: "POST", headers,
      body: JSON.stringify({
        p_webhook_id: header(req, "webhook-id"), p_email: email,
        p_payment_id: p.id || null, p_membership_id: p.membership_id || null, p_plan_id: p.variant_id || null
      })
    });
  } catch { console.error("whop-webhook: Supabase injoignable"); return res.status(500).json({ error: "db" }); }
  // Échec : 500 pour que Whop renvoie le webhook plus tard.
  if (!r.ok) { console.error("whop-webhook: Supabase", r.status); return res.status(500).json({ error: "db" }); }
  const result = await r.json().catch(() => "");
  console.log("whop-webhook:", result);
  return res.status(200).json({ ok: true, result });
}

module.exports = handler;
module.exports.verify = verify;
module.exports.sign = sign;
module.exports.config = { api: { bodyParser: false } };
