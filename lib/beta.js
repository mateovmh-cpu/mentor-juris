// Limites de la bêta, appliquées côté serveur (utilisé par api/coach.js, api/corriger.js et api/photo.js).
// Tables et fonctions : supabase/beta.sql puis supabase/limites.sql, utilisées avec la clé service uniquement.
// Fonctions pas encore installées : ancien comptage. Base en panne : l'appel est refusé, jamais laissé passer sans compter.
const SB_URL = process.env.SUPABASE_URL || "https://quszlzddqwhmnrjihded.supabase.co";
const SB_PUBLIC = process.env.SUPABASE_PUBLISHABLE_KEY || "sb_publishable_WdcG0rZi3lTWrmjq3dyS2A_bf7R0y2c";
const BUDGET_USD = Number(process.env.BETA_BUDGET_USD) || 10;
const LIMITS = { coursesPerAccount: 3, photosPerDay: 10, exercicesPerDay: 40, explicationsPerDay: 20, essaisPerDay: 20 };
// Dépense maximale d'un compte par jour : un seul étudiant ne peut pas vider le budget de tous.
const USER_DAY_USD = Number(process.env.BETA_USER_DAY_USD) || 0.8;

// Tarifs Anthropic en dollars par token (prompts de moins de 100 000 tokens).
const PRICES = {
  "claude-haiku-5-5": { in: 0.10 / 1e6, out: 0.50 / 1e6 },
  "claude-sonnet-5-5": { in: 2 / 1e6, out: 10 / 1e6 }
};

const parisDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(d);
const parisMonth = (d = new Date()) => parisDay(d).slice(0, 7);

async function checkUser(token) {
  if (!token) return null;
  try {
    const r = await fetch(SB_URL + "/auth/v1/user", { headers: { apikey: SB_PUBLIC, Authorization: "Bearer " + token } });
    if (!r.ok) return null;
    const u = await r.json();
    return u && u.id ? u : null;
  } catch { return null; }
}

// Appel REST avec la clé service. Renvoie { ok, missing, data }.
async function admin(path, opts = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return { ok: false, missing: true };
  const headers = { apikey: key, "Content-Type": "application/json", ...(opts.headers || {}) };
  if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;
  try {
    const r = await fetch(SB_URL + "/rest/v1/" + path, { ...opts, headers });
    if (r.status === 404) return { ok: false, missing: true };
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      if (/PGRST20[25]|42P01|42883|does not exist|Could not find/i.test(t)) return { ok: false, missing: true };
      console.error("beta admin", r.status, t.slice(0, 200));
      return { ok: false };
    }
    const txt = await r.text();
    return { ok: true, data: txt ? JSON.parse(txt) : null };
  } catch (e) {
    console.error("beta admin", e && e.message);
    return { ok: false };
  }
}

const enc = encodeURIComponent;
// undefined = stockage indisponible, null = aucune ligne.
async function usageGet(uid, day, kind, ref) {
  const r = await admin(`beta_usage?select=n,payload&user_id=eq.${enc(uid)}&day=eq.${enc(day)}&kind=eq.${enc(kind)}&ref=eq.${enc(ref)}`);
  if (!r.ok) return undefined;
  return (r.data && r.data[0]) || null;
}
async function usageList(uid, day, kind) {
  const r = await admin(`beta_usage?select=ref,n&user_id=eq.${enc(uid)}&day=eq.${enc(day)}&kind=eq.${enc(kind)}`);
  return r.ok ? r.data || [] : undefined;
}
async function usageSet(uid, day, kind, ref, n, payload) {
  const row = { user_id: uid, day, kind, ref, n, updated_at: new Date().toISOString() };
  if (payload !== undefined) row.payload = payload;
  return admin("beta_usage?on_conflict=user_id,day,kind,ref", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(row)
  });
}

// Un compte peut faire travailler le coach sur 3 cours au plus. Renvoie false si ce cours serait le 4e.
async function courseAllowed(uid, course) {
  const rows = await usageList(uid, "-", "course");
  if (rows === undefined) return true;
  if (rows.some((r) => r.ref === course)) return true;
  if (rows.length >= LIMITS.coursesPerAccount) return false;
  await usageSet(uid, "-", "course", course, 1);
  return true;
}

const rpc = (name, args) => admin("rpc/" + name, { method: "POST", body: JSON.stringify(args) });
// Compte d'abord, appelle ensuite : des demandes simultanées ne passent pas la limite.
// Renvoie { ok: true, n } ou { ok: false, n, panne }.
async function take(uid, day, kind, ref, max, pas = 1) {
  const r = await rpc("prend", { uid, d: day, k: kind, r: ref, pas, plafond: max });
  if (r.ok) return r.data === null ? { ok: false, n: max } : { ok: true, n: Number(r.data) };
  if (!r.missing) return { ok: false, n: max, panne: true };
  const row = await usageGet(uid, day, kind, ref), n = row ? row.n : 0;
  if (n + pas > max) return { ok: false, n };
  await usageSet(uid, day, kind, ref, Math.max(0, n + pas));
  return { ok: true, n: n + pas };
}
// Rend ce qui a été pris quand l'appel n'a pas abouti.
const give = (uid, day, kind, ref, pas = 1) => take(uid, day, kind, ref, 2000000000, -pas);
// Compteur commun à tous les comptes. Fonction pas installée : non limité.
async function takeCommun(kind, max) {
  const r = await rpc("prend_commun", { d: parisDay(), k: kind, plafond: max });
  return r.ok ? r.data !== null : !!r.missing;
}

function estimate(model, promptChars, maxTokens) {
  const p = PRICES[model] || PRICES["claude-sonnet-5-5"];
  return (promptChars / 3) * p.in + maxTokens * p.out;
}
// Réserve la dépense maximale d'un appel, pour le compte (par jour) puis pour tous (par mois).
// Renvoie { uid, day, usd, unites } à passer à settle, ou { error: "limit" | "budget" | "server" }.
async function reserve(uid, usd) {
  const day = parisDay(), unites = Math.ceil(usd * 1e5);
  if (uid) {
    const t = await take(uid, day, "cout", "", Math.round(USER_DAY_USD * 1e5), unites);
    if (!t.ok) return { error: t.panne ? "server" : "limit" };
  }
  const rendre = () => uid ? give(uid, day, "cout", "", unites) : null;
  const r = await rpc("reserve_spend", { m: parisMonth(), amount: usd, plafond: BUDGET_USD });
  if (r.ok && r.data !== null) return { uid, day, usd, unites };
  if (r.ok) { await rendre(); return { error: "budget" }; }
  if (!r.missing) { await rendre(); return { error: "server" }; }
  const l = await admin(`beta_spend?select=usd&month=eq.${enc(parisMonth())}`);
  if (!l.ok && !l.missing) { await rendre(); return { error: "server" }; }
  if (Number((l.data && l.data[0] && l.data[0].usd) || 0) + usd > BUDGET_USD) { await rendre(); return { error: "budget" }; }
  return { uid, day, usd: 0, unites };
}
function cost(model, usage) {
  const p = PRICES[model] || PRICES["claude-sonnet-5-5"], u = usage || {};
  return (u.input_tokens || 0) * p.in + (u.cache_creation_input_tokens || 0) * p.in * 1.25
    + (u.cache_read_input_tokens || 0) * p.in * 0.1 + (u.output_tokens || 0) * p.out;
}
// Remplace la réservation par la dépense réelle (0 si rien n'a été facturé).
async function settle(res, usd) {
  const d = usd - res.usd, u = Math.ceil(usd * 1e5) - res.unites;
  await Promise.all([
    d ? rpc("add_spend", { m: parisMonth(), amount: d }) : null,
    res.uid && u ? take(res.uid, res.day, "cout", "", 2000000000, u) : null
  ]);
}

// Appel à l'API Anthropic, avec réservation de la dépense avant et dépense réelle enregistrée après.
// images : photos JPEG en base64, placées avant le texte (environ 1 600 tokens chacune pour l'estimation).
// uid : le compte qui demande. Renvoie { text } ou { error: "limit" | "budget" | "upstream" | "server", status }.
async function callClaude({ uid, model, system, prompt, maxTokens, fast, images, effort }) {
  const imgs = Array.isArray(images) ? images : [];
  const pris = await reserve(uid, estimate(model, (system || "").length + prompt.length + imgs.length * 1600 * 3, maxTokens));
  if (pris.error) return { error: pris.error };
  const content = imgs.length
    ? [...imgs.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })), { type: "text", text: prompt }]
    : prompt;
  const body = { model, max_tokens: maxTokens, system, messages: [{ role: "user", content }] };
  if (fast && model === "claude-haiku-5-5") body.thinking = { type: "disabled" };
  if (effort) body.output_config = { effort };   // la réflexion compte dans max_tokens
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await r.json();
    if (!r.ok) {
      console.error("Anthropic", r.status, JSON.stringify(data).slice(0, 300));
      await settle(pris, 0).catch(() => {});
      return { error: "upstream", status: r.status, type: data && data.error && data.error.type ? String(data.error.type).slice(0, 40) : "" };
    }
    await settle(pris, cost(model, data.usage)).catch(() => {});
    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text || "").join("");
    return { text, stop: data.stop_reason };
  } catch (e) {
    // Réponse perdue en route : elle a pu être facturée, la réservation reste.
    console.error("Server", e && e.message);
    return { error: "server" };
  }
}

// Même appel, mais la réponse arrive au fil de l'eau : onText reçoit chaque morceau dès qu'il est écrit.
// Renvoie { text, usage } ou { error, status, text, usage }. La dépense est à enregistrer par l'appelant, après l'envoi.
async function streamClaude({ model, system, messages, maxTokens, onText }) {
  let text = "", usage = {};
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, stream: true, thinking: { type: "disabled" } }),
      signal: AbortSignal.timeout(45000)
    });
    if (!r.ok) {
      const t = await r.text().catch(() => "");
      console.error("Anthropic", r.status, t.slice(0, 300));
      return { error: "upstream", status: r.status, text, usage };
    }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "", error = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const l of lines) {
        if (!l.startsWith("data:")) continue;
        let e; try { e = JSON.parse(l.slice(5)); } catch { continue; }
        if (e.type === "message_start") usage = { ...((e.message || {}).usage || {}) };
        else if (e.type === "message_delta") usage = { ...usage, ...(e.usage || {}) };
        else if (e.type === "error") error = "upstream";
        else if (e.type === "content_block_delta" && e.delta && e.delta.type === "text_delta") { text += e.delta.text; onText(e.delta.text); }
      }
    }
    return error ? { error, text, usage } : { text, usage };
  } catch (e) {
    console.error("Server", e && e.message);
    // Coupé en route : on compte au moins ce qui a été écrit.
    return { error: "server", text, usage: { ...usage, output_tokens: Math.max(usage.output_tokens || 0, Math.ceil(text.length / 3)) } };
  }
}

module.exports = { LIMITS, parisDay, checkUser, usageGet, usageSet, courseAllowed, take, give, takeCommun, reserve, settle, cost, estimate, callClaude, streamClaude };
