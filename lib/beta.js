// Limites de la bêta, appliquées côté serveur (utilisé par api/coach.js, api/corriger.js et api/photo.js).
// Tables : beta_usage et beta_spend (voir supabase/beta.sql), lues et écrites avec la clé service uniquement.
// Si les tables n'existent pas encore, les limites restent ouvertes (fail-open) et l'app continue de marcher.
const SB_URL = process.env.SUPABASE_URL || "https://quszlzddqwhmnrjihded.supabase.co";
const SB_PUBLIC = process.env.SUPABASE_PUBLISHABLE_KEY || "sb_publishable_WdcG0rZi3lTWrmjq3dyS2A_bf7R0y2c";
const BUDGET_USD = Number(process.env.BETA_BUDGET_USD) || 10;
const LIMITS = { coursesPerAccount: 3, asksPerDay: 5, photosPerDay: 10 };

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

// Compte une question au coach. Renvoie false si la limite du jour est atteinte.
async function takeAsk(uid) {
  const day = parisDay();
  const row = await usageGet(uid, day, "ask", "");
  if (row === undefined) return true;
  const n = row ? row.n : 0;
  if (n >= LIMITS.asksPerDay) return false;
  await usageSet(uid, day, "ask", "", n + 1);
  return true;
}

function estimate(model, promptChars, maxTokens) {
  const p = PRICES[model] || PRICES["claude-sonnet-5-5"];
  return (promptChars / 3) * p.in + maxTokens * p.out;
}
// true si la dépense prévue reste sous le plafond mensuel (ou si le compteur n'est pas encore installé).
async function budgetAllows(cost) {
  const r = await admin(`beta_spend?select=usd&month=eq.${enc(parisMonth())}`);
  if (!r.ok) return true;
  const spent = Number((r.data && r.data[0] && r.data[0].usd) || 0);
  return spent + cost <= BUDGET_USD;
}
async function recordSpend(model, usage) {
  const p = PRICES[model] || PRICES["claude-sonnet-5-5"];
  const u = usage || {};
  const usd = (u.input_tokens || 0) * p.in + (u.cache_creation_input_tokens || 0) * p.in * 1.25
    + (u.cache_read_input_tokens || 0) * p.in * 0.1 + (u.output_tokens || 0) * p.out;
  if (usd > 0) await admin("rpc/add_spend", { method: "POST", body: JSON.stringify({ m: parisMonth(), amount: usd }) });
  return usd;
}

// Appel à l'API Anthropic, avec contrôle du plafond avant et enregistrement de la dépense après.
// images : photos JPEG en base64, placées avant le texte (environ 1 600 tokens chacune pour l'estimation).
// Renvoie { text } ou { error: "budget" | "upstream" | "server", status }.
async function callClaude({ model, system, prompt, maxTokens, fast, images, effort }) {
  const imgs = Array.isArray(images) ? images : [];
  if (!(await budgetAllows(estimate(model, (system || "").length + prompt.length + imgs.length * 1600 * 3, maxTokens)))) return { error: "budget" };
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
      return { error: "upstream", status: r.status, type: data && data.error && data.error.type ? String(data.error.type).slice(0, 40) : "" };
    }
    await recordSpend(model, data.usage).catch(() => {});
    const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text || "").join("");
    return { text, stop: data.stop_reason };
  } catch (e) {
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

module.exports = { LIMITS, parisDay, checkUser, usageGet, usageSet, courseAllowed, takeAsk, budgetAllows, estimate, recordSpend, callClaude, streamClaude };
