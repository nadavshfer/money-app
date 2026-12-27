// ממקם את מקומות המים לפי OpenStreetMap (Overpass), ליד המיקום המשוער שבקובץ המקור
import fs from "node:fs";
const src = JSON.parse(fs.readFileSync(new URL("./water-src.json", import.meta.url)));
const dist = (a, b, c, d) => { const R = 6371, r = x => x * Math.PI / 180, dl = r(c - a), dg = r(d - b); const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const esc = s => s.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&");
const WATERY = t => t && (t.natural === "spring" || t.natural === "waterfall" || t.natural === "water" || t.waterway || t.leisure === "swimming_area" || t.leisure === "park" || t.leisure === "nature_reserve" || t.boundary === "protected_area" || t.tourism);
const BB = "29.4,34.2,33.4,35.95";
const Q = `[out:json][timeout:180];(nwr["natural"~"^(spring|waterfall|water)$"]["name"](${BB});nwr["waterway"~"^(stream|river)$"]["name"](${BB});nwr["leisure"~"^(nature_reserve|swimming_area)$"]["name"](${BB});nwr["boundary"="protected_area"]["name"](${BB}););out center tags;`;
let els = [];
for (let attempt = 0; attempt < 6 && !els.length; attempt++) {
  for (const host of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]) {
    try {
      const r = await fetch(host, { method: "POST", body: "data=" + encodeURIComponent(Q), headers: { "User-Agent": "personal-events-map/1.0", "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(200000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      els = (await r.json()).elements || []; console.log("got", els.length, "from", host); break;
    } catch (e) { console.log("overpass fail", host, e.message); }
  }
  if (!els.length) await new Promise(r => setTimeout(r, 20000));
}
const norm = s => (s || "").replace(/["׳״'\-–]/g, " ").replace(/\s+/g, " ").trim();
const out = [];
for (const [name, kind, verdict, reason, lat, lng, sources] of src) {
  const core = norm(name.replace(/\(.*?\)/g, ""));
  const alt = (name.match(/\((.*?)\)/) || [])[1]; const altN = alt ? norm(alt) : null;
  let best = null;
  for (const el of els) {
    const t = el.tags || {}; const nm = norm(t["name:he"] || t.name);
    if (!nm || !(nm.includes(core) || (altN && nm.includes(altN)))) continue;
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon; if (la == null) continue;
    const d = dist(lat, lng, la, lo);
    const score = d - (t.natural === "spring" || t.natural === "waterfall" ? 3 : 0) - (nm === core ? 2 : 0);
    if (!best || score < best.score) best = { score, d, la, lo, tags: t };
  }
  const ok = best && best.d < 12;
  out.push({ name, kind, verdict, reason, lat: ok ? +best.la.toFixed(5) : lat, lng: ok ? +best.lo.toFixed(5) : lng, approx: !ok, osm: ok ? (best.tags["name:he"] || best.tags.name || "") : "", sources });
  console.log(ok ? "OSM " : "APPROX", name, ok ? `${best.d.toFixed(1)}km ${best.tags.name} ${best.tags.natural || best.tags.waterway || ""}` : "");
}
if (!els.length) { console.log("no OSM data, keeping existing file"); process.exit(0); }
fs.writeFileSync(new URL("../water.json", import.meta.url), JSON.stringify({ updated: Date.now(), places: out }));
