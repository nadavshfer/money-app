// ממקם את מקומות המים לפי OpenStreetMap (Overpass), ליד המיקום המשוער שבקובץ המקור
import fs from "node:fs";
const src = JSON.parse(fs.readFileSync(new URL("./water-src.json", import.meta.url)));
const dist = (a, b, c, d) => { const R = 6371, r = x => x * Math.PI / 180, dl = r(c - a), dg = r(d - b); const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
const esc = s => s.replace(/[.*+?^${}()|[\]\\"]/g, "\\$&");
const WATERY = t => t && (t.natural === "spring" || t.natural === "waterfall" || t.natural === "water" || t.waterway || t.leisure === "swimming_area" || t.leisure === "park" || t.leisure === "nature_reserve" || t.boundary === "protected_area" || t.tourism);
const out = [];
for (const [name, kind, verdict, reason, lat, lng, sources] of src) {
  const core = name.replace(/\(.*?\)/g, "").trim();
  const q = `[out:json][timeout:25];(nwr["name"~"${esc(core)}"](around:15000,${lat},${lng});nwr["name:he"~"${esc(core)}"](around:15000,${lat},${lng}););out center 30;`;
  let best = null;
  for (const host of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try {
      const r = await fetch(host, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "User-Agent": "personal-events-map/1.0", "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(40000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      for (const el of j.elements || []) {
        const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon; if (la == null) continue;
        const d = dist(lat, lng, la, lo);
        const score = d - (WATERY(el.tags) ? 5 : 0) - (el.tags?.natural === "spring" || el.tags?.natural === "waterfall" ? 3 : 0);
        if (!best || score < best.score) best = { score, d, la, lo, tags: el.tags };
      }
      break;
    } catch (e) { console.log("overpass fail", host, e.message); }
  }
  const ok = best && best.d < 12;
  out.push({ name, kind, verdict, reason, lat: ok ? +best.la.toFixed(5) : lat, lng: ok ? +best.lo.toFixed(5) : lng, approx: !ok, osm: ok ? (best.tags.name || "") : "", sources });
  console.log(ok ? "OSM " : "APPROX", name, ok ? `${best.d.toFixed(1)}km ${best.tags.name} ${best.tags.natural || best.tags.waterway || best.tags.leisure || ""}` : "");
  await new Promise(r => setTimeout(r, 1500));
}
fs.writeFileSync(new URL("../water.json", import.meta.url), JSON.stringify({ updated: Date.now(), places: out }));
