// מנוע העדכון של מפת האירועים: מושך ידיעות, ממקם אותן וכותב events.json
// הרצה: node update.mjs <תיקיית-נתונים>
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = process.argv[2] || "./out";
const KEY = process.env.GEMINI_API_KEY || "";
const MODELS = (process.env.GEMINI_MODELS || "gemini-flash-lite-latest,gemini-2.5-flash-lite,gemini-flash-latest,gemini-2.5-flash").split(",");
const NOW = Date.now();
const H = 3600e3;
const KEEP_MS = 24 * H;
const UA = "Mozilla/5.0 (personal events map)";
const BBOX = { s: 29.3, n: 33.45, w: 34.2, e: 35.95 };

const RSS = [
  { name: "ynet", url: "https://www.ynet.co.il/Integration/StoryRss1854.xml" },
  { name: "וואלה", url: "https://rss.walla.co.il/feed/22" },
  { name: "מעריב", url: "https://www.maariv.co.il/Rss/RssFeedsMivzakiChadashot" },
  { name: "N12", url: "https://rcs.mako.co.il/rss/31750a2610f26110VgnVCM1000005201000aRCRD.xml" },
];
const TG = [
  { name: "פיקוד העורף (טלגרם)", ch: "PikudHaOref_all", verified: true },
  { name: "דובר צה״ל (טלגרם)", ch: "idfofficial", verified: true },
  { name: "חדשות מהשטח (טלגרם)", ch: "yediotnewsil", verified: false },
];

const status = { sources: {}, ai: KEY ? "pending" : "off" };
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), "utf8")); } catch { return d; } };
const writeJson = (f, o) => fs.writeFileSync(path.join(DATA_DIR, f), JSON.stringify(o));

async function get(url, ms = 15000) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "he" }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.text();
}
const decode = s => (s || "")
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim();
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`, "i")); return m ? m[1] : ""; };

async function readRss(src) {
  const xml = await get(src.url);
  const items = [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(m => m[0]);
  return items.map(it => {
    const title = decode(tag(it, "title"));
    const desc = decode(tag(it, "description"));
    const link = decode(tag(it, "link")) || decode(tag(it, "guid"));
    const t = Date.parse(decode(tag(it, "pubDate"))) || NOW;
    return { id: "rss:" + (link || title), source: src.name, url: link, text: desc && !desc.startsWith(title) ? `${title}. ${desc}` : (desc || title), title, time: t, verified: true };
  }).filter(x => x.title);
}

async function readTelegram(src) {
  const html = await get(`https://t.me/s/${src.ch}`);
  const out = [];
  for (const m of html.matchAll(/<div class="tgme_widget_message [^"]*"[^>]*data-post="([^"]+)"([\s\S]*?)(?=<div class="tgme_widget_message_wrap|$)/g)) {
    const body = m[2];
    const tm = body.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const dt = body.match(/<time[^>]*datetime="([^"]+)"/);
    const text = tm ? decode(tm[1]) : "";
    if (!text) continue;
    out.push({ id: "tg:" + m[1], source: src.name, url: `https://t.me/${m[1]}`, text: text.slice(0, 600), title: text.slice(0, 140), time: dt ? Date.parse(dt[1]) : NOW, verified: src.verified });
  }
  return out;
}

// ---- יישובים (מצופר): שם -> קואורדינטות ----
async function loadPlaces() {
  let cache = readJson("places.json", null);
  if (cache && NOW - cache.at < 7 * 24 * H && cache.list?.length) return cache.list;
  try {
    const j = JSON.parse(await get("https://www.tzevaadom.co.il/static/cities.json?v=9"));
    const obj = j.cities || j;
    const list = [];
    for (const [k, c] of Object.entries(obj)) {
      const he = c.he || k, lat = +c.lat, lng = +c.lng;
      if (!lat || !lng) continue;
      list.push([he, lat, lng]);
    }
    if (list.length) { writeJson("places.json", { at: NOW, list }); status.sources["רשימת יישובים"] = list.length; return list; }
  } catch (e) { status.sources["רשימת יישובים"] = "שגיאה: " + e.message; }
  return cache?.list || [];
}

function buildIndex(list) {
  const idx = new Map();
  for (const [he, lat, lng] of list) {
    const names = [he];
    if (he.includes(" - ")) names.push(he.split(" - ")[0].trim());
    for (const n of names) {
      const key = n.replace(/["׳״']/g, "").trim();
      if (key.length < 3) continue;
      if (!idx.has(key) || n === he) idx.set(key, { name: n, lat, lng });
    }
  }
  return idx;
}
const STOP = new Set(["מרכז", "צפון", "דרום", "שרון", "גליל", "עמק", "נווה", "כפר", "גבעה", "רמה", "חוף", "יער", "שדה", "אור", "ברק", "שלום", "אמונה", "עוצם", "מבטחים", "שומרה", "נטע", "רעים", "שוקדה", "תקומה", "אחוזה", "בית", "עדי", "מגן", "יבול", "נועם", "גבעות", "אביב", "כרמל", "בני אדם", "משמרות", "אביגדור", "אמונים", "גאולים", "שתולים", "זמר", "יציץ", "ניר", "דורות", "מסלול", "אומן", "ברכה", "תלמי", "הדר", "חירות", "צור", "יד", "אזור", "מטה", "גבעת"]);
function geocodeText(text, idx) {
  const clean = " " + text.replace(/["׳״']/g, "").replace(/[.,:;!?()\[\]\-–]/g, " ") + " ";
  let best = null;
  for (const [key, v] of idx) {
    if (key.length < 3 || STOP.has(key)) continue;
    const i = clean.indexOf(key);
    if (i < 1) continue;
    const before = clean.slice(Math.max(0, i - 2), i);
    const after = clean[i + key.length];
    const okBefore = before.endsWith(" ") || / [בלמוהכש]$/.test(before) || /(ב|ל|מ)ה$/.test(clean.slice(i - 3, i));
    if (!okBefore || after !== " ") continue;
    if (!best || key.length > best.key.length) best = { key, ...v };
  }
  return best;
}

// ---- סיווג בלי בינה מלאכותית ----
const KW = {
  security: ["ירי", "רקט", "טיל", "יירוט", "נפילה", "פיגוע", "דקיר", "דריס", "מחבל", "חדירה", "פיצוץ", "כטב", "רחפן", "צבע אדום", "אזעק", "חיסול", "תקיפה", "פצוע", "נהרג", "הרוג", "חשד ל", "חפץ חשוד", "מטען"],
  protest: ["הפגנ", "מפגינ", "מחאה", "עצרת", "צעד"],
  road: ["חסימ", "נחסם", "חסום", "נסגר לתנועה", "סגירת כביש", "פקק", "תאונ", "התהפכ", "עומסי תנועה", "צומת"],
};
const kwRe = Object.fromEntries(Object.entries(KW).map(([c, ks]) => [c, new RegExp(`(^|[\\s"'(״])[ובלמהכש]{0,3}(${ks.join("|")})`)]));
const FOREIGN = /(אוקראינ|רוסיה|פוטין|כווית|איראן|ארה"ב|טראמפ|סוריה|לבנון|תימן|עזה|אירופ|סין|ריקול)/;
function kwCategory(t) {
  if (FOREIGN.test(t)) return null;
  for (const c of ["protest", "road", "security"]) if (kwRe[c].test(t)) return c;
  return null;
}

// ---- Gemini ----
async function gemini(items, recent) {
  const prompt = `אתה עוזר שממפה אירועים בישראל עבור מפה אישית. לכל ידיעה ממוספרת החלט:
relevant: האם זה אירוע שקורה עכשיו במקום מסוים בישראל (או בשטחים ובגבולות) וכדאי להציג במפה: אירוע ביטחוני, אזעקה, הפגנה, חסימת כביש, תאונה קשה, או אירוע בולט שמדברים עליו. ידיעות פוליטיות כלליות, כלכלה, ספורט, חו"ל ודעות: false.
category: אחד מ- security, protest, road, other.
title: כותרת קצרה בעברית, עד 12 מילים.
place: שם המקום המדויק ביותר (יישוב, צומת, כביש), או "" אם אין מקום ברור. אזור כללי כמו "הצפון" = "".
lat, lng: קואורדינטות משוערות של המקום אם place לא ריק, אחרת null.
same_as: אם זה אותו אירוע כמו אחד מהאירועים הקיימים ברשימה, ה-id שלו, אחרת null.
אירועים קיימים: ${JSON.stringify(recent)}
ידיעות: ${JSON.stringify(items.map((x, i) => ({ i, source: x.source, text: x.text.slice(0, 400) })))}`;
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.1, responseMimeType: "application/json",
      responseSchema: { type: "ARRAY", items: { type: "OBJECT", properties: {
        i: { type: "INTEGER" }, relevant: { type: "BOOLEAN" }, category: { type: "STRING" }, title: { type: "STRING" },
        place: { type: "STRING" }, lat: { type: "NUMBER", nullable: true }, lng: { type: "NUMBER", nullable: true }, same_as: { type: "STRING", nullable: true } },
        required: ["i", "relevant", "category", "title", "place"] } },
    },
  };
  let last = "";
  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": KEY }, body: JSON.stringify(body), signal: AbortSignal.timeout(50000),
        });
        if (r.ok) { const j = await r.json(); status.model = model; return JSON.parse(j.candidates?.[0]?.content?.parts?.[0]?.text || "[]"); }
        last = `${model} HTTP ${r.status}`;
        if (r.status === 404 || r.status === 400) break; // דגם לא קיים: לנסות את הבא
        if (r.status === 429) break; // מכסה של הדגם הזה: לנסות את הבא
      } catch (e) { last = `${model} ${e.message}`; }
      await new Promise(res => setTimeout(res, 3000));
    }
  }
  throw Object.assign(new Error(last), { quota: /429/.test(last) });
}

// ---- צופר: התרעות ----
async function readAlerts(idx) {
  const out = [];
  try {
    const hist = JSON.parse(await get("https://api.tzevaadom.co.il/alerts-history"));
    status.alertGroups = Array.isArray(hist) ? hist.length : typeof hist;
    const newest = Math.max(0, ...(hist || []).flatMap(g => (g.alerts || []).map(a => a.time || 0)));
    status.lastAlertHoursAgo = newest ? Math.round((NOW / 1000 - newest) / 360) / 10 : null;
    for (const g of hist || []) for (const a of g.alerts || []) {
      if (a.isDrill) continue;
      const t = (a.time || 0) * 1000;
      if (NOW - t > KEEP_MS) continue;
      for (const city of a.cities || []) {
        const p = idx.get(city.replace(/["׳״']/g, "")) || idx.get(city.split(" - ")[0]);
        if (!p) continue;
        out.push({ id: `alert:${g.id}:${city}`, cat: "alert", title: `התרעה: ${threatName(a.threat)}`, text: `התרעה ב${city}`, place: city, lat: p.lat, lng: p.lng, time: t, sources: [{ name: "צופר", url: "https://www.tzevaadom.co.il/" }], verified: true });
      }
    }
    status.sources["צופר"] = out.length;
  } catch (e) { status.sources["צופר"] = "שגיאה: " + e.message; }
  return out;
}
const threatName = n => ({ 0: "ירי רקטות וטילים", 1: "חומרים מסוכנים", 2: "חשש לחדירת מחבלים", 3: "רעידת אדמה", 4: "צונאמי", 5: "חדירת כלי טיס עוין", 6: "אירוע רדיולוגי", 7: "אירוע לא קונבנציונלי", 8: "התרעה" }[n] || "התרעה");

// ---- ריצה ----
fs.mkdirSync(DATA_DIR, { recursive: true });
const prev = readJson("events.json", { events: [], unplaced: [] });
const state = readJson("state.json", { seen: {} });
for (const [k, t] of Object.entries(state.seen)) if (NOW - t > 2 * KEEP_MS) delete state.seen[k];

const places = await loadPlaces();
const idx = buildIndex(places);

const raw = [];
await Promise.all([
  ...RSS.map(async s => { try { const x = await readRss(s); raw.push(...x); status.sources[s.name] = x.length; } catch (e) { status.sources[s.name] = "שגיאה: " + e.message; } }),
  ...TG.map(async s => { try { const x = await readTelegram(s); raw.push(...x); status.sources[s.name] = x.length; } catch (e) { status.sources[s.name] = "שגיאה: " + e.message; } }),
]);
const fresh = raw.filter(x => !state.seen[x.id] && NOW - x.time < 6 * H).sort((a, b) => a.time - b.time);
const firstRun = Object.keys(state.seen).length === 0;

let events = prev.events.filter(e => e.cat !== "alert" && NOW - e.time < KEEP_MS);
let unplaced = (prev.unplaced || []).filter(e => NOW - e.time < 6 * H);

function addEvent(e) {
  const dup = events.find(x => x.cat === e.cat && x.place && x.place === e.place && Math.abs(x.time - e.time) < 2 * H);
  if (dup) { mergeInto(dup, e); return; }
  events.push(e);
}
function mergeInto(dst, e) {
  for (const s of e.sources) if (!dst.sources.some(x => x.url === s.url)) dst.sources.push(s);
  if (e.verified) dst.verified = true;
  dst.time = Math.max(dst.time, e.time);
}
const mk = (x, o) => ({ id: x.id, cat: o.cat, title: o.title || x.title, text: x.text, place: o.place || "", lat: o.lat, lng: o.lng, time: x.time, sources: [{ name: x.source, url: x.url }], verified: x.verified });

let batch = fresh.slice(-40);
let aiDone = false;
if (KEY && batch.length) {
  try {
    const recent = events.slice(-40).map(e => ({ id: e.id, title: e.title, place: e.place }));
    const res = await gemini(batch, recent);
    for (const r of res) {
      const x = batch[r.i]; if (!x || !r.relevant) continue;
      const cat = ["security", "protest", "road", "other"].includes(r.category) ? r.category : "other";
      const same = r.same_as && events.find(e => e.id === r.same_as);
      if (same) { mergeInto(same, mk(x, { cat })); continue; }
      // סדר עדיפות: שם יישוב מדויק מהמילון > קואורדינטות של Gemini (בגבולות הארץ) > חיפוש שם יישוב בטקסט
      const inIL = r.lat != null && r.lng != null && r.lat > BBOX.s && r.lat < BBOX.n && r.lng > BBOX.w && r.lng < BBOX.e;
      let p = r.place ? idx.get(r.place.replace(/["׳״']/g, "").trim()) : null;
      let lat = p?.lat, lng = p?.lng;
      if (!p && r.place && inIL) { lat = r.lat; lng = r.lng; }
      else if (!p && r.place) { p = geocodeText(r.place, idx) || geocodeText(x.text, idx); lat = p?.lat; lng = p?.lng; }
      if (lat != null) addEvent(mk(x, { cat, title: r.title, place: r.place, lat, lng }));
      else unplaced.push({ id: x.id, cat, title: r.title || x.title, time: x.time, sources: [{ name: x.source, url: x.url }], verified: x.verified });
    }
    status.ai = "ok"; aiDone = true;
  } catch (e) { status.ai = e.quota ? "quota" : "שגיאה: " + e.message.slice(0, 120); }
}
if (!aiDone) {
  for (const x of batch) {
    const cat = kwCategory(x.text); if (!cat) continue;
    const p = geocodeText(x.text, idx);
    if (p) addEvent(mk(x, { cat, place: p.name, lat: p.lat, lng: p.lng }));
    else unplaced.push({ id: x.id, cat, title: x.title, time: x.time, sources: [{ name: x.source, url: x.url }], verified: x.verified });
  }
}
for (const x of batch) state.seen[x.id] = NOW;
if (firstRun) for (const x of raw) state.seen[x.id] ??= NOW; // לא לעבד שוב את הישן

const alerts = await readAlerts(idx);
// התרעות: אחת לכל יישוב (האחרונה)
const byCity = new Map();
for (const a of alerts) { const o = byCity.get(a.place); if (!o || a.time > o.time) byCity.set(a.place, a); }

unplaced = [...new Map(unplaced.map(u => [u.id, u])).values()].sort((a, b) => b.time - a.time).slice(0, 30);
events = [...events, ...byCity.values()].sort((a, b) => a.time - b.time);

writeJson("events.json", { updated: NOW, events, unplaced, status });
writeJson("state.json", state);
console.log(JSON.stringify({ events: events.length, unplaced: unplaced.length, fresh: fresh.length, status }, null, 1));
