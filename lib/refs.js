// Références juridiques : un article, un arrêt ou une date d'arrêt n'est affiché que s'il figure dans la source fournie.
const A_VERIFIER = "Référence à vérifier dans ton cours.";
const norm = (t) => String(t || "").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00a0\u202f\u2009]/g, " ").replace(/[’‘]/g, "'");
const plat = (t) => norm(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// Codes et textes : le numéro ne suffit pas, 1240 du Code civil n'est pas 1240 du Code pénal.
const CODES = [["procciv", /code de procedure civile|\bcpc\b/], ["procpen", /code de procedure penale|\bcpp\b/], ["civil", /code civil(?!e)|(?:^|[^a-z])c\. ?civ/], ["penal", /code penal(?!e)|(?:^|[^a-z])c\. ?pen/],
  ["commerce", /code de commerce|(?:^|[^a-z])c\. ?com\b/], ["travail", /code du travail|(?:^|[^a-z])c\. ?trav/], ["conso", /code de la consommation|(?:^|[^a-z])c\. ?conso/], ["cja", /code de justice administrative|\bcja\b/],
  ["cgct", /code general des collectivites|\bcgct\b/], ["crpa", /code des relations entre le public|\bcrpa\b/], ["constitution", /\bconstitution\b/], ["cedh", /convention europeenne|\bcedh\b/], ["ddhc", /declaration des droits|\bddhc\b/]];
// Premier code nommé juste après le numéro, avant une autre référence.
function codeApres(suite) {
  const t = suite.slice(0, 60).split(/\bart|[;:()]|\d/)[0];
  let best = null;
  for (const [k, re] of CODES) { const m = t.match(re); if (m && (!best || m.index < best[1])) best = [k, m.index]; }
  return best && best[0];
}
const NUM = "(?:[lrda]\\.? ?)?\\d+(?:[-.]\\d+)*";
const ART = new RegExp(`\\bart(?:icle)?s?\\.? *(${NUM}(?: *(?:,|et|a|ou) *${NUM})*)`, "g");
const NUM_CODE = /\b(\d{2,}(?:-\d+)*) (?:du |de la |de l'|de )?(?=code |c\. ?(?:civ|pen|com\b|trav|conso)|constitution)/g;
const AUTRES = /\bconsiderants? *(?:n[°o] *)?(\d+)|(?:§ *|\bparagraphes? +)(\d+)/g;
const MOIS = ["jan", "fev", "mar", "avr", "mai", "juin", "juil", "aou", "sep", "oct", "nov", "dec"];
const DATE = /\b(\d{1,2})(?:er)? +(janv?|fevr?|mars|avr|mai|juin|juil|aout|sept?|oct|nov|dec)[a-z]*\.? +(\d{4})/g;
const JURI = /\b(?:cass|civ|com|soc|crim|ce|cc|cjue|cjce|cedh|ass|cons|conseil|cour|chambres?|tribunal|arrets?|decisions?|jurisprudences?)\b/;
// Après « arrêt », ces mots désignent une juridiction, pas un nom d'arrêt.
const PAS_NOM = /^(?:cour|conseil|cass|cassation|ce|cc|ca|caa|civ|com|soc|crim|ass|assemblee|chambre|ch|tribunal|ta|tc|cjue|cjce|cedh|etat|france|le|la|les|un|une|ce|il|elle|en|dans|article|art|code|l|d)$/;
const dates = (t) => [...t.matchAll(DATE)].map((m) => `${Number(m[1])}-${MOIS.findIndex((x) => m[2].startsWith(x))}-${m[3]}`);
const chiffres = (t) => [...t.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/g)].map((m) => `${Number(m[1])}-${Number(m[2]) - 1}-${m[3]}`);
const iso = (t) => [...t.matchAll(/\b(\d{4})-(\d\d)-(\d\d)\b/g)].map((m) => `${Number(m[3])}-${Number(m[2]) - 1}-${m[1]}`);

function refsOk(s, notes) {
  const t = plat(s);
  if (!/\d|arret|jurisprudence|decision/.test(t)) return true;
  const src = plat(notes);
  const vu = (n) => { const e = n.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&"); return [...src.matchAll(new RegExp("(?<!\\d)(?<!\\d[-.])" + e + "(?!\\d)", "g"))]; };
  const okNum = (n, suite) => {
    const occ = vu(n);
    if (!occ.length) return false;
    const code = codeApres(suite);
    if (!code) return true;
    const la = new Set(occ.map((m) => codeApres(src.slice(m.index + m[0].length))).filter(Boolean));
    if (la.size) return la.has(code);
    return CODES.find(([k]) => k === code)[1].test(src) || !CODES.some(([, re]) => re.test(src));
  };
  for (const m of t.matchAll(ART)) {
    const suite = t.slice(m.index + m[0].length), nums = m[1].match(/\d+(?:[-.]\d+)*/g).map((x) => x.replace(/\.$/, ""));
    // Dans une liste, un petit nombre isolé peut être autre chose (« l'article 1240 et 2 conditions »).
    if (nums.some((n, k) => (k === 0 || /\d{3}|-/.test(n)) && !okNum(n, suite))) return false;
  }
  for (const m of t.matchAll(NUM_CODE)) if (!okNum(m[1], t.slice(m.index + m[1].length))) return false;
  for (const m of t.matchAll(AUTRES)) if (!vu(m[1] || m[2]).length) return false;
  if (JURI.test(t)) {
    const la = new Set([...dates(src), ...chiffres(src), ...iso(src)]);
    if (dates(t).some((d) => !la.has(d))) return false;
    for (const m of t.matchAll(/\b(?:arret|decision|jurisprudence)s?\b[^.;]{0,40}?\b(1[89]\d\d|20\d\d)\b/g)) if (!vu(m[1]).length) return false;
  }
  for (const m of norm(s).matchAll(/(?:^|[^\p{L}])(?:[Aa]rr[êe]ts?|[Jj]urisprudences?) +(?:d[eu] +|« *)?(\p{Lu}[\p{L}'-]+)/gu)) {
    const n = plat(m[1]).replace(/^[ld]'/, "");
    if (!PAS_NOM.test(n) && !src.includes(n)) return false;
  }
  return true;
}
// Découpe en phrases sans couper « art. 1240 » ni « Cass. civ. ».
const PHRASE = /(?<!(?:^|[^\p{L}])(?:art|al|cass|civ|com|soc|crim|ass|plén|ch|c|mr?|mme|cf|ex|av|janv|févr|juill|sept|oct|nov|déc|n|pén|trav))([.?!…])(\s+)/iu;
function doux(s, notes) {
  if (refsOk(s, notes)) return s;
  let reste = String(s), out = "", dit = false;
  while (reste) {
    const m = reste.match(PHRASE), fin = m ? m.index + m[0].length : reste.length, p = reste.slice(0, fin);
    reste = reste.slice(fin);
    if (refsOk(p, notes)) out += p;
    else if (!dit) { out += A_VERIFIER + (m ? m[2] : ""); dit = true; }
  }
  return out.trim();
}
module.exports = { refsOk, doux, A_VERIFIER };
