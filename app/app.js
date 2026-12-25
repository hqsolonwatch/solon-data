// Solon Watch web app. Plain JavaScript, no build step.
// Reads the data pipeline's files (data/app/*.json and per-bill files) and, when configured,
// uses Supabase for sign-in, saved location and followed bills.

const CFG = window.SOLON_CONFIG || {};
const DATA = CFG.DATA_URL || "../data/";
const $ = (s, el = document) => el.querySelector(s);
const main = $("#main");
const dlg = $("#dlg");

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MONTHS = ["Jan.", "Feb.", "March", "April", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];
const day = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-").map(Number); return `${MONTHS[m - 1]} ${d}`; };
const dayYear = (iso) => { if (!iso) return ""; const [y] = iso.split("-"); return `${day(iso)}, ${y}`; };
const money = (n) => "$" + Math.round(n).toLocaleString("en-US");
const short = (n) => {
  if (n == null) return "—";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(n >= 1e8 ? 0 : 1).replace(/\.0$/, "") + "M";
  if (n >= 1e3) return "$" + Math.round(n / 1e3) + "K";
  return "$" + Math.round(n);
};
const PARTY = { D: "Democrat", R: "Republican", I: "Independent" };
const STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia", PR: "Puerto Rico", GU: "Guam", VI: "U.S. Virgin Islands", AS: "American Samoa", MP: "Northern Mariana Islands" };
const ordinal = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const districtName = (code) => {
  const st = code.slice(0, 2), num = code.slice(3), nm = STATES[st] || st;
  return num === "AL" ? `${nm}’s at-large district` : `${nm}’s ${ordinal(parseInt(num, 10))} District`;
};
const lastName = (n) => { const p = n.replace(/,?\s+(Jr\.|Sr\.|II|III|IV)$/, "").split(" "); return p[p.length - 1]; };
const honor = (m) => (m.ch === "s" ? "Sen. " : "Rep. ") + lastName(m.n);
const castClass = (c) => (c === "Yea" ? "Yea" : c === "Nay" ? "Nay" : "nv");
const TYPE = { hr: "H.R.", s: "S.", hjres: "H.J.Res.", sjres: "S.J.Res.", hres: "H.Res.", sres: "S.Res.", hconres: "H.Con.Res.", sconres: "S.Con.Res." };
const labelFromId = (id) => { const m = /^([a-z]+)(\d+)-(\d+)$/.exec(id || ""); return m ? `${TYPE[m[1]] || m[1]} ${m[2]}` : id; };
const congressOf = (id) => Number((/-(\d+)$/.exec(id || "") || [])[1] || 0);
const store = {
  get(k, d) { try { const v = localStorage.getItem("solon:" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("solon:" + k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const getJSON = async (path) => { const r = await fetch(DATA + path, { cache: "no-cache" }); if (!r.ok) throw new Error(path + " " + r.status); return r.json(); };
function toast(text) {
  const t = document.createElement("div");
  t.className = "toast"; t.setAttribute("role", "status"); t.textContent = text;
  document.body.appendChild(t); setTimeout(() => t.remove(), 3200);
}

// ---------------------------------------------------------------- state
const S = {
  core: null, bills: null,
  loc: store.get("loc", null),            // { district, zip }
  ui: { mapOpen: false, pin: null, addrMsg: "", busy: false, showAll: {}, money: { ch: "s", party: "all", sort: "r", q: "" } },
  sb: null, user: null, follows: new Set(), digest: true,
};
const byId = () => { if (!S._byId) S._byId = Object.fromEntries(S.core.members.map((m) => [m.id, m])); return S._byId; };
function repsFor(code) {
  if (!code) return { sens: [], rep: null };
  const st = code.slice(0, 2);
  const sens = S.core.members.filter((m) => m.ch === "s" && m.st === st).sort((a, b) => a.n.localeCompare(b.n));
  const rep = S.core.members.find((m) => m.ch === "h" && m.d === code) || null;
  return { sens, rep };
}
async function loadBills() { if (!S.bills) S.bills = await getJSON("app/bills.json"); return S.bills; }
const FIPS = { "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV", "55": "WI", "56": "WY", "60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI" };

// Address -> district, from the U.S. Census Bureau's free geocoder. It doesn't allow ordinary
// cross-site requests, so it's called the way its documentation says: JSONP with a callback.
function censusLookup(address) {
  return new Promise((resolve, reject) => {
    const cb = "solonGeo" + Date.now() + Math.floor(Math.random() * 1e4);
    const tag = document.createElement("script");
    const done = () => { clearTimeout(timer); delete window[cb]; tag.remove(); };
    const timer = setTimeout(() => { done(); reject(new Error("timeout")); }, 15000);
    window[cb] = (data) => { done(); resolve(data); };
    tag.onerror = () => { done(); reject(new Error("network")); };
    tag.src = "https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress?address=" + encodeURIComponent(address) +
      "&benchmark=Public_AR_Current&vintage=Current_Current&format=jsonp&callback=" + cb;
    document.head.appendChild(tag);
  });
}
function censusCoords(lng, lat) {
  return new Promise((resolve, reject) => {
    const cb = "solonGeo" + Date.now() + Math.floor(Math.random() * 1e4);
    const tag = document.createElement("script");
    const done = () => { clearTimeout(timer); delete window[cb]; tag.remove(); };
    const timer = setTimeout(() => { done(); reject(new Error("timeout")); }, 15000);
    window[cb] = (data) => { done(); resolve(data); };
    tag.onerror = () => { done(); reject(new Error("network")); };
    tag.src = `https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=${lng}&y=${lat}&benchmark=Public_AR_Current&vintage=Current_Current&format=jsonp&callback=${cb}`;
    document.head.appendChild(tag);
  });
}
async function findCoords(lng, lat, zip) {
  const data = await censusCoords(lng, lat);
  const r = districtFrom(data?.result?.geographies || {});
  return r.error ? r : { ...r, zip: zip || "", lng, lat };
}
async function findAddress(address) {
  const data = await censusLookup(address);
  const m = data?.result?.addressMatches?.[0];
  if (!m) return { error: "Address not found. Include street number, city and state." };
  const r = districtFrom(m.geographies || {});
  if (r.error) return r;
  const zip = (/(\d{5})\s*$/.exec(m.matchedAddress || "") || [])[1] || "";
  return { ...r, zip, lng: m.coordinates.x, lat: m.coordinates.y };
}
function districtFrom(geos) {
  const keys = Object.keys(geos).filter((k) => /congressional district/i.test(k));
  const key = keys.find((k) => k.includes(S.core.congress + "th")) || keys[0];
  const cd = key && geos[key][0];
  if (!cd) return { error: "District not found for that spot. Try the map." };
  const st = FIPS[String(cd.GEOID || "").slice(0, 2)] || FIPS[cd.STATE];
  const num = String(cd.GEOID || "").slice(2, 4) || String(cd[Object.keys(cd).find((x) => /^CD\d+$/.test(x))] || "");
  if (!st || num === "98" || num === "ZZ") return { error: "D.C. and U.S. territories have a non-voting delegate, not a House district." };
  return { code: `${st}-${num === "00" ? "AL" : num.padStart(2, "0")}` };
}

// Address suggestions while typing (Geoapify, free plan). Optional: without a key, the box works without suggestions.
function setupSuggest(input, onPick) {
  const key = CFG.GEOAPIFY_KEY;
  if (!key) return;
  const list = document.createElement("ul");
  list.id = "addr-list"; list.className = "suggest"; list.setAttribute("role", "listbox"); list.hidden = true;
  input.parentNode.appendChild(list);
  input.setAttribute("role", "combobox"); input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", "addr-list"); input.setAttribute("aria-expanded", "false");
  let items = [], active = -1, timer = null, ctrl = null;
  const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  const draw = () => {
    list.innerHTML = items.map((it, i) => `<li role="option" id="addr-opt-${i}" aria-selected="${i === active}" data-i="${i}">${esc(it.line1)}<span>${esc(it.line2)}</span></li>`).join("")
      + `<li class="credit" aria-hidden="true">Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener">Geoapify</a></li>`;
    list.hidden = !items.length; input.setAttribute("aria-expanded", String(!!items.length));
    input.setAttribute("aria-activedescendant", active >= 0 ? `addr-opt-${active}` : "");
  };
  const pick = (i) => { const it = items[i]; if (!it) return; input.value = it.full; close(); onPick(it); };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 4) { items = []; close(); return; }
    timer = setTimeout(async () => {
      try {
        ctrl?.abort(); ctrl = new AbortController();
        const r = await fetch(`https://api.geoapify.com/v1/geocode/autocomplete?text=${encodeURIComponent(q)}&filter=countrycode:us&limit=5&lang=en&format=json&apiKey=${encodeURIComponent(key)}`, { signal: ctrl.signal });
        const d = await r.json();
        items = (d.results || []).filter((x) => x.lat && x.lon).map((x) => ({
          line1: x.address_line1 || x.formatted, line2: x.address_line2 || "", full: x.formatted, lat: x.lat, lng: x.lon,
          zip: x.postcode || "", exact: ["building", "amenity"].includes(x.result_type) || !!x.housenumber,
        }));
        active = -1; draw();
      } catch { /* aborted or offline: keep typing */ }
    }, 250);
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % items.length; draw(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + items.length) % items.length; draw(); }
    else if (e.key === "Enter" && active >= 0) { e.preventDefault(); pick(active); }
    else if (e.key === "Escape") close();
  });
  list.addEventListener("mousedown", (e) => { const li = e.target.closest("[data-i]"); if (li) { e.preventDefault(); pick(Number(li.dataset.i)); } });
  input.addEventListener("blur", () => setTimeout(close, 150));
}

// ---------------------------------------------------------------- street-level map
// MapLibre with OpenFreeMap's free tiles. District lines: a light national file at first, then each
// state's full-detail Census lines as you zoom in. The map element is created once and kept, so
// redrawing the page doesn't reload it.
const MAP = { el: null, map: null, ready: null, us: null, hi: { type: "FeatureCollection", features: [] }, states: new Set(), marker: null };
function loadAsset(tag, attrs) { return new Promise((res, rej) => { const e = document.createElement(tag); Object.assign(e, attrs); e.onload = res; e.onerror = rej; document.head.appendChild(e); }); }
function ensureMap() {
  if (MAP.ready) return MAP.ready;
  MAP.el = document.createElement("div");
  MAP.el.className = "mlmap";
  MAP.ready = (async () => {
    await Promise.all([
      loadAsset("link", { rel: "stylesheet", href: "https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.css" }),
      loadAsset("script", { src: "https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.js" }),
    ]);
    const map = new maplibregl.Map({ container: MAP.el, style: "https://tiles.openfreemap.org/styles/dark", center: [-96.5, 38.5], zoom: 3.2, minZoom: 2, maxZoom: 17, cooperativeGestures: matchMedia("(pointer: coarse)").matches });
    MAP.map = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    await new Promise((r) => map.on("load", r));
    MAP.us = await getJSON("app/districts/us.geojson");
    map.addSource("lo", { type: "geojson", data: MAP.us });
    map.addSource("hi", { type: "geojson", data: MAP.hi });
    map.addLayer({ id: "lo-fill", type: "fill", source: "lo", paint: { "fill-color": "#000", "fill-opacity": 0.01 } });
    map.addLayer({ id: "lo-line", type: "line", source: "lo", maxzoom: 9, paint: { "line-color": "#e8b923", "line-opacity": 0.6, "line-width": 1 } });
    map.addLayer({ id: "hi-fill", type: "fill", source: "hi", paint: { "fill-color": "#000", "fill-opacity": 0.01 } });
    map.addLayer({ id: "sel-fill", type: "fill", source: "hi", filter: ["==", ["get", "code"], ""], paint: { "fill-color": "#8fdcb4", "fill-opacity": 0.18 } });
    map.addLayer({ id: "sel-fill-lo", type: "fill", source: "lo", filter: ["==", ["get", "code"], ""], paint: { "fill-color": "#8fdcb4", "fill-opacity": 0.18 } });
    map.addLayer({ id: "hi-line", type: "line", source: "hi", minzoom: 6, paint: { "line-color": "#e8b923", "line-opacity": 0.9, "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1, 12, 2.5, 16, 4] } });
    map.addLayer({ id: "sel-line", type: "line", source: "hi", filter: ["==", ["get", "code"], ""], paint: { "line-color": "#8fdcb4", "line-width": ["interpolate", ["linear"], ["zoom"], 6, 2, 14, 4] } });
    map.on("moveend", loadVisibleStates);
    map.on("click", (e) => {
      const f = map.queryRenderedFeatures(e.point, { layers: ["hi-fill"] })[0] || map.queryRenderedFeatures(e.point, { layers: ["lo-fill"] })[0];
      setPin(f ? f.properties.code : null, e.lngLat.lng, e.lngLat.lat);
      render();
    });
    map.on("mouseenter", "lo-fill", () => { map.getCanvas().style.cursor = "crosshair"; });
    return map;
  })();
  return MAP.ready;
}
async function loadState(st) {
  if (MAP.states.has(st)) return;
  MAP.states.add(st);
  let feats = [];
  try { feats = (await getJSON(`app/districts/${st}.geojson`)).features; }
  catch {
    // Full-detail lines not built yet: use each district's medium-detail outline.
    const codes = MAP.us.features.map((f) => f.properties.code).filter((c) => c.startsWith(st + "-"));
    const got = await Promise.all(codes.map((c) => getJSON(`districts/shapes/${c}.geojson`).catch(() => null)));
    feats = got.filter(Boolean).map((f) => ({ type: "Feature", properties: { code: f.properties.code }, geometry: f.geometry }));
  }
  MAP.hi.features.push(...feats);
  MAP.map?.getSource("hi")?.setData(MAP.hi);
}
function loadVisibleStates() {
  const map = MAP.map;
  if (!map || map.getZoom() < 6) return;
  const seen = new Set(map.queryRenderedFeatures({ layers: ["lo-fill"] }).map((f) => f.properties.code.slice(0, 2)));
  [...seen].slice(0, 6).forEach(loadState);
}
function setPin(code, lng, lat) {
  S.ui.pin = { code, lng, lat };
  const map = MAP.map; if (!map) return;
  const f = ["==", ["get", "code"], code || ""];
  ["sel-fill", "sel-fill-lo", "sel-line"].forEach((id) => map.setFilter(id, f));
  if (!MAP.marker) MAP.marker = new maplibregl.Marker({ color: "#e8b923" });
  MAP.marker.setLngLat([lng, lat]).addTo(map);
}
async function showOnMap(code, lng, lat, zoom = 13) {
  const map = await ensureMap();
  if (code) await loadState(code.slice(0, 2));
  setPin(code, lng, lat);
  map.flyTo({ center: [lng, lat], zoom, essential: true });
}

// ---------------------------------------------------------------- accounts (Supabase)
async function initAuth() {
  if (!CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY) return;
  try {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    S.sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, { auth: { detectSessionInUrl: true, flowType: "implicit" } });
    const { data } = await S.sb.auth.getSession();
    await setUser(data.session?.user || null);
    S.sb.auth.onAuthStateChange((event, session) => {
      setUser(session?.user || null).then(() => {
        const next = store.get("next", null);
        if (event === "SIGNED_IN" && next) { store.set("next", null); location.hash = next; } else render();
      });
    });
  } catch (e) { console.warn("Sign-in unavailable", e); S.sb = null; }
}
async function setUser(user) {
  S.user = user;
  $("#acct-link").textContent = user ? "Your account" : "Sign in";
  S.follows = new Set();
  if (!user || !S.sb) return;
  const [{ data: prof }, { data: fol }] = await Promise.all([
    S.sb.from("profiles").select("zip,district,digest").eq("id", user.id).maybeSingle(),
    S.sb.from("follows").select("bill_id").eq("user_id", user.id),
  ]);
  (fol || []).forEach((f) => S.follows.add(f.bill_id));
  if (prof) {
    S.digest = prof.digest !== false;
    if (prof.district && !S.loc) { S.loc = { district: prof.district, zip: prof.zip || "" }; store.set("loc", S.loc); }
    else if (S.loc && S.loc.district !== prof.district) saveProfile();
  } else saveProfile();
}
async function saveProfile() {
  if (!S.sb || !S.user) return;
  await S.sb.from("profiles").upsert({ id: S.user.id, zip: S.loc?.zip || null, district: S.loc?.district || null, digest: S.digest, updated_at: new Date().toISOString() });
}
async function toggleFollow(bid) {
  if (!S.sb) { toast("Accounts aren’t switched on yet."); return; }
  if (!S.user) { location.hash = "#/account?next=" + encodeURIComponent(location.hash || "#/"); return; }
  if (S.follows.has(bid)) {
    const { error } = await S.sb.from("follows").delete().eq("user_id", S.user.id).eq("bill_id", bid);
    if (!error) { S.follows.delete(bid); toast("Stopped following " + labelFromId(bid)); }
  } else {
    const { error } = await S.sb.from("follows").insert({ user_id: S.user.id, bill_id: bid });
    if (!error) { S.follows.add(bid); toast("Following " + labelFromId(bid) + ". It’ll be in your daily digest when it moves."); }
  }
  render();
}
const followBtn = (bid) => {
  if (!S.sb) return "";   // following needs accounts, which turn on once Supabase is set up
  const on = S.follows.has(bid);
  return `<button class="btn small" type="button" data-follow="${esc(bid)}" aria-pressed="${on}">${on ? "Following" : "Follow"}</button>`;
};

function setLocation(code, zip, addr) {
  S.loc = { district: code, zip: zip || "", addr: addr || "" };
  store.set("loc", S.loc);
  saveProfile();
}

// ---------------------------------------------------------------- messaging (official contact forms)
function openComposer({ bid, label, title, before, people, generic }) {
  const loc = S.loc;
  const draft = (stance, why) => {
    if (generic) return [`Hello,`, ``, `I’m a constituent${loc?.zip ? ` in ZIP code ${loc.zip}` : loc ? ` in ${districtName(loc.district)}` : ""}.`, why ? `\n${why}` : "", ``, `Thank you.`].join("\n").replace(/\n{3,}/g, "\n\n");
    const ask = before
      ? `When ${label}${title ? `, the ${title},` : ""} comes up for a vote, please vote ${stance === "n" ? "no" : "yes"}.`
      : `I ${stance === "n" ? "oppose" : "support"} ${label}${title ? `, the ${title}` : ""}, and I wanted you to know where I stand on your vote.`;
    return [`Hello,`, ``, `I’m a constituent${loc?.zip ? ` in ZIP code ${loc.zip}` : loc ? ` in ${districtName(loc.district)}` : ""}. ${ask}`, why ? `\n${why}` : "", ``, `Thank you.`].filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n");
  };
  const key = "draft:" + (bid || "to:" + people.map((m) => m.id).join(","));
  const saved = store.get(key, null);
  dlg.innerHTML = `
    <div class="dlg-head"><h2 id="dlg-title">${generic ? "Message " + esc(people.map(honor).join(" and ")) : (before ? "Message before the vote: " : "Tell them what you think: ") + esc(label)}</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close">×</button></div>
    <div class="dlg-body">
      <fieldset style="border:0;padding:0;margin:0" ${generic ? "hidden" : ""}><legend class="kicker">${before ? "You want them to vote" : "You"}</legend>
        <div class="stance">
          <button class="btn" type="button" data-stance="y" aria-pressed="true">${before ? "Yes" : "Support it"}</button>
          <button class="btn" type="button" data-stance="n" aria-pressed="false">${before ? "No" : "Oppose it"}</button>
        </div></fieldset>
      <label class="kicker" for="why">${generic ? "What you want them to know" : "Why it matters to you (optional)"}</label>
      <textarea id="why" rows="2" style="min-height:70px" placeholder="In your own words."></textarea>
      <label class="kicker" for="draft" style="display:block;margin-top:12px">Your message</label>
      <textarea id="draft"></textarea>
      <ol class="howto">
        <li>Tap a button. Your message is copied and their form opens.</li>
        <li>Add your name and address there.</li>
        <li>Paste your message and send.</li></ol>
      <ul class="send-list">${people.map((m) => `
        <li><span><b style="color:var(--chalk)">${esc(honor(m))}</b><br><span class="kicker">${m.ph ? `Or call <a href="tel:${esc(m.ph)}">${esc(m.ph)}</a>` : ""}${m.web ? `${m.ph ? ". " : ""}<a href="${esc(m.web)}" target="_blank" rel="noopener">Website</a>` : ""}</span>
            <span class="sent-note kicker" data-note="${esc(m.id)}" role="status"></span></span>
          <button class="btn go small" type="button" data-send="${esc(m.id)}">${m.fv ? "Copy message, open contact form" : "Copy message, open contact page"}</button></li>`).join("")}
      </ul>
      <p class="src">Saved on this device until you send it. Solon Watch never sees it.</p>
    </div>`;
  let stance = saved?.stance || "y";
  const why = $("#why", dlg), box = $("#draft", dlg);
  let edited = !!saved?.edited;
  why.value = saved?.why || "";
  const keep = () => store.set(key, { stance, why: why.value, text: box.value, edited });
  const refresh = () => { if (!edited) box.value = draft(stance, why.value.trim()); keep(); };
  if (saved?.edited && saved.text) box.value = saved.text;
  dlg.querySelectorAll("[data-stance]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.stance === stance)));
  refresh();
  box.addEventListener("input", () => { edited = true; keep(); });
  why.addEventListener("input", refresh);
  dlg.querySelectorAll("[data-stance]").forEach((b) => b.addEventListener("click", () => {
    stance = b.dataset.stance;
    dlg.querySelectorAll("[data-stance]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    edited = false; refresh();
  }));
  dlg.querySelectorAll("[data-send]").forEach((b) => b.addEventListener("click", () => {
    const m = byId()[b.dataset.send];
    // Copy first, while the tap still counts as the person's action. The selection-based copy
    // works everywhere; the clipboard API is tried as well where it's available.
    let copied = false;
    box.focus(); box.select(); box.setSelectionRange(0, box.value.length);
    try { copied = document.execCommand("copy"); } catch { copied = false; }
    try { navigator.clipboard?.writeText(box.value).catch(() => {}); copied = copied || !!navigator.clipboard; } catch { /* older browsers */ }
    const url = m.form || m.web;
    if (url) window.open(url, "_blank", "noopener");
    const note = dlg.querySelector(`[data-note="${CSS.escape(m.id)}"]`);
    if (note) note.innerHTML = copied
      ? `<br><b style="color:var(--reflect)">Copied.</b> Paste it on their form.`
      : `<br><b style="color:var(--lane)">Copy it from the box above,</b> then paste it on their form.`;
  }));
  dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());
  dlg.showModal();
}

// ---------------------------------------------------------------- shared pieces
function personRow(m) {
  return `<li><span class="chamber ${m.ch}" aria-hidden="true">${m.ch === "s" ? "S" : "H"}</span>
    <span><span class="who">${esc(m.n)}</span><br><span class="sub">${m.ch === "s" ? "Senator" : "Representative"}, <span class="party ${m.p}">${PARTY[m.p]}</span></span></span></li>`;
}
function whatLine(x, id) {
  const bid = x.bid || id;
  return `${x.w ? `<p class="what">${esc(x.w)}${bid ? ` <a class="full" href="#/bill/${esc(bid)}?full=1">Full explanation</a>` : ""}</p>` : `<p class="what" style="color:var(--muted)">No summary yet.${bid ? ` <a class="full" href="#/bill/${esc(bid)}">Bill details</a>` : ""}</p>`}${x.was ? `<span class="was">Introduced as the ${esc(x.was)}</span>` : ""}`;
}
function billHeading(b, bid, label) {
  return `<span class="bill-num">${esc(label)}</span>${b.t ? ` <a href="#/bill/${esc(bid)}" style="color:var(--chalk);font-weight:700;text-decoration:none">${esc(b.t)}</a>` : ` <a href="#/bill/${esc(bid)}">Bill details</a>`}`;
}

// ---------------------------------------------------------------- views
function viewHome() {
  const code = S.loc?.district;
  const R = repsFor(code);
  const people = [...R.sens, ...(R.rep ? [R.rep] : [])];
  const pin = S.ui.pin;
  const pinPeople = pin?.code ? (() => { const P = repsFor(pin.code); return [...(P.rep ? [P.rep] : []), ...P.sens]; })() : [];
  const pp = pin?.code ? S.core.pp[pin.code] : null;

  const hero = `
    <section class="intro" aria-label="About Solon Watch">
      <p class="intro-h">You voted them in. Now tell them what you want.</p>
      <p>Most people only hear about bills from attack ads. See what Congress is voting on, how your representatives vote and who funds them, and tell them where you stand before they vote.</p>
    </section>
    <section class="sign has-tab" aria-labelledby="h1">
      <button class="tab" type="button" data-act="map" aria-label="${code ? "Your district, " + esc(code) + ". Open the map" : "Open the map"}">${code ? esc(code) : "Map"}</button>
      <h1 id="h1">Your Congress</h1>
      <p>${code ? esc(districtName(code)) : "Enter your address to see who represents you."}</p>
      <form class="where" id="addrform">
        <div class="field grow"><label for="addr">Your street address</label>
          <input id="addr" type="text" autocomplete="${CFG.GEOAPIFY_KEY ? "off" : "street-address"}" placeholder="2 Portland Fish Pier, Portland, ME" value="${esc(S.loc?.addr || "")}" required></div>
        <button class="btn go" type="submit" ${S.ui.busy ? "disabled" : ""}>${S.ui.busy ? "Looking it up…" : "Find my district"}</button>
        <button class="btn on-sign" type="button" data-act="map" aria-expanded="${S.ui.mapOpen}">Pick on the map</button>
      </form>
      ${S.ui.addrMsg ? `<p class="msg-err" role="alert">${esc(S.ui.addrMsg)}</p>` : ""}
      <p class="sign-note">Looked up by the U.S. Census Bureau. Saved only on this device.</p>
    </section>`;

  const map = S.ui.mapOpen ? `
    <section class="map" aria-labelledby="maph">
      <div class="map-head"><h2 id="maph">District map</h2>
        <div class="map-tools"><button class="icon-btn" type="button" data-act="map-close" aria-label="Close map">×</button></div></div>
      <div class="map-body">
        <div class="map-view" id="mapslot"></div>
        <div class="map-side" aria-live="polite">
          ${pin?.code ? `
            <span class="code">${esc(pin.code)}</span><h3>${esc(districtName(pin.code))}</h3>
            <ul class="people">${pinPeople.map(personRow).join("")}${pinPeople.some((m) => m.ch === "h") ? "" : `<li><span class="chamber h">H</span><span><span class="who">Vacant seat</span><br><span class="sub">Filled by a special election</span></span></li>`}</ul>
            ${pp != null ? `<p class="kicker">Compactness <b class="num" style="color:var(--chalk)">${pp.toFixed(2)}</b> (a circle is 1)</p>` : ""}
            ${pin.code === code ? `<p class="kicker"><b style="color:var(--reflect)">Your district</b></p>` : `<div class="row-btns"><button class="btn go" type="button" data-act="use-pin">Use this location</button></div>`}` : pin ? `
            <h3>No district there</h3><p class="kicker">Try another spot.</p>` : `
            <h3>Tap a spot</h3><p class="kicker">Yellow lines are district boundaries. Zoom in to see streets.</p>`}
        </div>
      </div>
    </section>` : "";

  const reps = code ? `
    <section aria-label="Your representatives" class="reps">${people.map((m) => {
      const lv = m.lv;
      return `<article class="rep">
        <div class="rep-id"><span class="chamber ${m.ch}" aria-hidden="true">${m.ch === "s" ? "S" : "H"}</span>
          <div><span class="party ${m.p}">${PARTY[m.p]}</span><h3>${esc(m.n)}</h3>
          <p class="role">${m.ch === "s" ? "U.S. Senator, " + esc(STATES[m.st] || m.st) : "U.S. Representative, " + esc(m.d)}</p></div></div>
        <div><p class="kicker">Latest bill vote</p>
          ${lv ? `<p style="margin:0"><span class="cast ${castClass(lv.c)}">${esc(lv.c)}</span> on ${billHeading(lv, lv.bid, lv.b)}. ${esc(lv.r)}, ${esc(day(lv.dt))}.</p>${whatLine(lv)}` : `<p class="what">No bill votes yet.</p>`}</div>
        <div><p class="kicker">Raised: <b class="num" style="color:var(--chalk)">${esc(short(m.r))}</b></p>
          ${m.sh ? `<div class="mix" role="img" aria-label="${m.sh[0]}% from donors giving $200 or less, ${m.sh[1]}% from larger donors, ${m.sh[2]}% from PACs and parties"><span style="width:${m.sh[0]}%"></span><span style="width:${m.sh[1]}%"></span><span style="width:${m.sh[2]}%"></span></div>
          <p class="mix-key">${m.sh[0]}% small donors, ${m.sh[1]}% large, ${m.sh[2]}% PACs</p>` : ""}</div>
        <div class="row-btns">
          <button class="btn go small" type="button" data-msg="${esc(m.id)}">Message</button>
          <a class="btn small" href="#/money/${esc(m.id)}">Money</a></div>
      </article>`; }).join("")}
      ${R.rep ? "" : `<article class="rep"><div class="rep-id"><span class="chamber h">H</span><div><h3>Vacant seat</h3><p class="role">U.S. Representative, ${esc(code)}</p></div></div><p class="what">Empty until a special election.</p></article>`}
    </section>` : "";

  const up = S.core.upcoming;
  const coming = `
    <div class="two">
      <section class="main" aria-labelledby="ahead">
        <div class="sign-small"><h2 id="ahead">Coming up</h2></div>
        ${up.length ? `<ul class="bills">${up.slice(0, S.ui.showAll.up ? 99 : 6).map((c) => `
          <li class="bill"><div class="bill-text">
            <span class="bill-num">${esc(c.b)}</span> <span class="kicker">${c.ch === "h" ? "House floor" : "Senate floor"}</span>
            <h3><a href="#/bill/${esc(c.bid)}">${esc(c.t || c.b)}</a></h3>
            ${whatLine(c)}
            <p class="status">${c.status === "Coming up" ? "<b>Coming up</b>" : esc(c.status)}${c.week ? `, week of ${esc(day(c.week))}` : ""}</p></div>
            <div class="bill-acts">
              ${c.status === "Coming up" || c.status.startsWith("Expected") ? `<button class="btn go small" type="button" data-before="${esc(c.bid)}" data-ch="${c.ch}">Message before vote</button>` : ""}
              ${followBtn(c.bid)}</div></li>`).join("")}</ul>${up.length > 6 && !S.ui.showAll.up ? `<button class="btn small more" type="button" data-more="up">Show all ${up.length} bills on the schedule</button>` : ""}` : `<p class="empty">Nothing scheduled yet.</p>`}
      </section>
      ${S.sb ? `<aside>
        <div class="panel"><h2>Daily digest</h2>
          <p style="font-size:15.5px">One email when bills you follow move. Free.</p>
          ${S.user ? `<a class="btn small" href="#/account">Your bills (${S.follows.size})</a>` : `<a class="btn go small" href="#/account">Sign in</a>`}</div>
      </aside>` : ""}
    </div>`;

  const week = S.core.week;
  const sRows = week.filter((w) => w.ch === "s"), hRows = week.filter((w) => w.ch === "h");
  const castCell = (m, id) => { const v = m?.wk?.[id] || (m ? "—" : ""); return `<td><span class="cast ${castClass(v)}">${esc(v)}</span></td>`; };
  const billCell = (w) => `<td><span class="bill-num">${esc(w.b)}</span> <a class="t" href="#/bill/${esc(w.bid)}" style="color:var(--chalk);text-decoration:none">${esc(w.t || "")}</a>${whatLine(w)}</td>`;
  const table = (all, cols, cells, label, key) => { const rows = all.slice(0, S.ui.showAll[key] ? 999 : 8); return all.length ? `<div class="scroll"><table><caption class="sr">${label}</caption>
      <thead><tr><th scope="col">Bill</th><th scope="col">Date</th>${cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}<th scope="col">Result</th></tr></thead>
      <tbody>${rows.map((w) => `<tr>${billCell(w)}<td class="num" style="white-space:nowrap">${esc(day(w.dt))}</td>${cells(w)}<td style="white-space:nowrap">${esc(w.res)}</td></tr>`).join("")}</tbody></table></div>${all.length > rows.length ? `<button class="btn small more" type="button" data-more="${key}">Show all ${all.length} ${label.split(" ")[0]} bill votes</button>` : ""}`
    : `<p class="empty">No votes in the last two weeks.</p>`; };
  const votes = `
    <section class="tables" aria-labelledby="votesh">
      <div class="sign-small"><h2 id="votesh">How they voted</h2></div>
      <h3 class="table-title"><span class="chamber s" aria-hidden="true">S</span>Senate</h3>
      ${table(sRows, code ? R.sens.map((m) => lastName(m.n)) : [], (w) => code ? R.sens.map((m) => castCell(m, w.id)).join("") : "", "Senate bill votes", "s")}
      <h3 class="table-title"><span class="chamber h" aria-hidden="true">H</span>House</h3>
      ${table(hRows, code ? [R.rep ? lastName(R.rep.n) : "Vacant"] : [], (w) => code ? castCell(R.rep, w.id) : "", "House bill votes", "h")}
      <p class="src">Final votes on bills, last two weeks. Updated ${esc(dayYear(S.core.asof))}.</p>
    </section>`;

  main.innerHTML = hero + map + reps + coming + votes;

  if (S.ui.mapOpen) {
    ensureMap().then((m) => { const slot = $("#mapslot"); if (slot && MAP.el.parentNode !== slot) { slot.appendChild(MAP.el); m.resize(); } })
      .catch(() => { const slot = $("#mapslot"); if (slot) slot.innerHTML = `<p class="kicker" style="padding:18px">The map didn’t load. Check your connection and try again.</p>`; });
    if (MAP.el && $("#mapslot")) { $("#mapslot").appendChild(MAP.el); MAP.map?.resize(); }
  }
  const lookUp = async (addr, fn) => {
    S.ui.addrMsg = ""; S.ui.busy = true; S.loc = { ...(S.loc || {}), addr }; render();
    let r;
    try { r = await fn(); } catch { r = { error: "The lookup didn’t respond. Try again or use the map." }; }
    S.ui.busy = false;
    if (r.error) { S.ui.addrMsg = r.error; return render(); }
    setLocation(r.code, r.zip, addr);
    S.ui.mapOpen = true;
    render();
    showOnMap(r.code, r.lng, r.lat).then(render).catch(() => {});
  };
  $("#addrform").addEventListener("submit", (e) => {
    e.preventDefault();
    const addr = $("#addr").value.trim();
    if (addr.length < 6) { S.ui.addrMsg = "Enter a street address, city and state."; return render(); }
    lookUp(addr, () => findAddress(addr));
  });
  setupSuggest($("#addr"), (it) => lookUp(it.full, async () => {
    const byAddr = it.exact ? await findAddress(it.full).catch(() => ({ error: "x" })) : { error: "x" };
    return byAddr.error ? findCoords(it.lng, it.lat, it.zip) : byAddr;
  }));
}

function viewMoney(selId) {
  const M = S.ui.money;
  const all = S.core.members.filter((m) => m.r != null);
  const sum = (a, f) => a.reduce((t, m) => t + f(m), 0);
  const sen = all.filter((m) => m.ch === "s"), hou = all.filter((m) => m.ch === "h");
  const withSh = all.filter((m) => m.sh);
  const small = Math.round(sum(withSh, (m) => m.r * m.sh[0]) / Math.max(1, sum(withSh, (m) => m.r)));
  const R = repsFor(S.loc?.district);
  const sel = selId ? byId()[selId] : null;
  if (sel && !selId.startsWith("_")) M.ch = M.ch === "mine" && [...R.sens, R.rep].includes(sel) ? "mine" : sel.ch;
  let list = M.ch === "mine" ? [...R.sens, ...(R.rep ? [R.rep] : [])] : all.filter((m) => m.ch === M.ch);
  if (M.party !== "all") list = list.filter((m) => m.p === M.party);
  const q = M.q.trim().toLowerCase();
  if (q) list = list.filter((m) => m.n.toLowerCase().includes(q) || m.st.toLowerCase() === q || (STATES[m.st] || "").toLowerCase().includes(q) || (m.d || "").toLowerCase() === q);
  const key = { r: (m) => m.r || 0, c: (m) => m.c || 0, small: (m) => (m.sh ? m.sh[0] : -1), pac: (m) => (m.sh ? m.sh[2] : -1) }[M.sort];
  list = list.slice().sort((a, b) => key(b) - key(a));
  const metric = (m) => (M.sort === "c" ? short(m.c) : m.sh ? (M.sort === "pac" ? m.sh[2] : m.sh[0]) + "%" : "—");
  const head = { r: "Small $", c: "Cash", small: "Small $", pac: "PAC $" }[M.sort];
  const chosen = sel || list[0];
  const tab = (id, label) => `<button type="button" role="tab" aria-selected="${M.ch === id}" data-tab="${id}">${label}</button>`;

  main.innerHTML = `
    <section class="sign" aria-labelledby="h1"><h1 id="h1">Money in Congress</h1>
      <p>${esc(String(S.core.cycle - 1))}–${esc(String(S.core.cycle))} campaign fundraising, from FEC reports.</p></section>
    <div class="tiles">
      <div class="tile"><div class="big">${short(sum(sen, (m) => m.r))}</div><div class="lbl">${sen.length} senators</div></div>
      <div class="tile"><div class="big">${short(sum(hou, (m) => m.r))}</div><div class="lbl">${hou.length} House members${hou.length > 435 ? " and delegates" : ""}</div></div>
      <div class="tile"><div class="big">${small}%</div><div class="lbl">from donors giving $200 or less</div></div>
    </div>
    <div class="filters">
      <div class="seg" role="tablist" aria-label="Who to show">${tab("s", "Senate")}${tab("h", "House")}${S.loc ? tab("mine", "Your members, " + esc(S.loc.district)) : ""}</div>
      <div class="field"><label for="party">Party</label><select id="party">
        ${[["all", "All parties"], ["D", "Democrats"], ["R", "Republicans"], ["I", "Independents"]].map(([v, l]) => `<option value="${v}" ${M.party === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="field"><label for="sort">Sort by</label><select id="sort">
        ${[["r", "Most raised"], ["c", "Most cash on hand"], ["small", "Highest small-donor share"], ["pac", "Highest PAC share"]].map(([v, l]) => `<option value="${v}" ${M.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="field" style="flex:1 1 220px"><label for="q">Search</label><input id="q" type="search" value="${esc(M.q)}" placeholder="Name or state"></div>
    </div>
    <div class="money">
      <section class="list" aria-label="Members">
        <div class="list-head"><span>#</span><span>Member</span><span class="r">Raised</span><span class="r m">${head}</span></div>
        <div class="list-scroll">${list.length ? list.map((m, i) => `
          <button class="list-row" type="button" data-pick="${esc(m.id)}" aria-pressed="${chosen && chosen.id === m.id}">
            <span class="num" style="color:var(--muted);font-size:15px">${i + 1}</span>
            <span style="min-width:0"><span class="nm">${esc(m.n)}</span><span class="sub"><span class="party ${m.p}">${m.p}</span>, ${esc(m.ch === "s" ? STATES[m.st] || m.st : m.d)}</span></span>
            <span class="num r" style="color:var(--chalk)">${short(m.r)}</span><span class="num r m">${metric(m)}</span></button>`).join("") : `<p class="empty" style="padding:16px">No members match.</p>`}</div>
        
      </section>
      <div class="money-side">
        <aside class="detail" aria-live="polite">${chosen ? moneyDetail(chosen) : `<p class="kicker">Pick a member.</p>`}</aside>
        ${S.core.lobby?.top?.length ? `<section class="panel lobby" aria-labelledby="lobh">
          <h2 id="lobh">Biggest lobbying spenders, ${esc(String(S.core.lobby.year))}</h2>
          <ol class="pacs">${S.core.lobby.top.map((x) => `<li><span>${esc(x.n)}</span><span class="num">${short(x.amt)}</span></li>`).join("")}</ol>
          <p class="src">Lobbying reports to Congress (lda.gov) that name bills Solon Watch tracks. Each report counted once.</p></section>` : ""}
      </div>
    </div>`;

  main.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { M.ch = b.dataset.tab; location.hash = "#/money"; render(); }));
  $("#party").addEventListener("change", (e) => { M.party = e.target.value; render(); });
  $("#sort").addEventListener("change", (e) => { M.sort = e.target.value; render(); });
  const qi = $("#q");
  qi.addEventListener("input", (e) => { M.q = e.target.value; const pos = qi.selectionStart; render(); const n = $("#q"); n.focus(); n.setSelectionRange(pos, pos); });
  main.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => { history.replaceState(null, "", "#/money/" + b.dataset.pick); render(); }));
}

function moneyDetail(m) {
  const sh = m.sh, lv = m.lv;
  const mix = sh ? [["PACs and party committees", sh[2], "#d7d8d2"], ["Individuals giving over $200", sh[1], "#8b9095"], ["Individuals giving $200 or less", sh[0], "#8fdcb4"]] : [];
  return `<span class="party ${m.p}">${PARTY[m.p]}</span><h2>${esc(m.n)}</h2>
    <p class="role" style="color:var(--muted);margin:2px 0 0">${m.ch === "s" ? "U.S. Senator, " + esc(STATES[m.st] || m.st) : "U.S. Representative, " + esc(districtName(m.d))}</p>
    <div class="figs"><div><span class="kicker">Raised</span><br><span class="big" title="${m.r != null ? money(m.r) : ""}">${short(m.r)}</span></div>
      <div><span class="kicker">Cash on hand</span><br><span class="big" title="${m.c != null ? money(m.c) : ""}">${short(m.c)}</span></div></div>
    <h3 style="font-size:var(--step-1);margin-bottom:8px">Donors</h3>
    ${mix.length ? mix.map(([l, p, c]) => `<div style="display:flex;justify-content:space-between;font-size:15.5px"><span>${l}</span><b class="num">${p}%</b></div><div class="bar"><i style="width:${p}%;background:${c}"></i></div>`).join("") : ""}
    ${m.hs != null ? `<p class="kicker">${m.hs}% of individual money from ${esc(STATES[m.st] || m.st)}</p>` : ""}
    ${m.pacs?.length ? `<h3 style="font-size:var(--step-1);margin:16px 0 0">Top PACs</h3><ul class="pacs">${m.pacs.map(([n, a]) => `<li><span>${esc(n)}</span><span class="num">${money(a)}</span></li>`).join("")}</ul>` : ""}
    <p class="kicker" style="margin-top:12px">Latest bill vote</p>
    ${lv ? `<p style="margin:0"><span class="cast ${castClass(lv.c)}">${esc(lv.c)}</span> on ${billHeading(lv, lv.bid, lv.b)}. ${esc(lv.r)}, ${esc(day(lv.dt))}.</p>${whatLine(lv)}` : `<p class="what">No bill votes recorded yet.</p>`}
    <div class="row-btns" style="margin-top:16px"><button class="btn go" type="button" data-msg="${esc(m.id)}">Message ${esc(honor(m))}</button></div>
    <p class="src">FEC filings${m.end ? " through " + esc(m.end) : ""}.</p>`;
}

async function viewBills() {
  await loadBills();
  const q = (S.ui.billQ || "").trim().toLowerCase();
  const rows = Object.entries(S.bills).filter(([id]) => congressOf(id) === S.core.congress)
    .filter(([id, b]) => !q || (b.b || "").toLowerCase().replace(/\s/g, "").includes(q.replace(/\s/g, "")) || (b.t || "").toLowerCase().includes(q) || (b.w || "").toLowerCase().includes(q) || (b.was || "").toLowerCase().includes(q))
    .sort((a, b) => (b[1].act?.dt || "").localeCompare(a[1].act?.dt || "")).slice(0, 60);
  main.innerHTML = `
    <section class="sign" aria-labelledby="h1"><h1 id="h1">Bills</h1>
      <p>What each bill actually does.</p></section>
    <div class="filters"><div class="field" style="flex:1 1 320px"><label for="bq">Search</label>
      <input id="bq" type="search" value="${esc(S.ui.billQ || "")}" placeholder="H.R. 2347, farm bill, permits"></div></div>
    <ul class="bills" style="margin:0 4px">${rows.map(([id, b]) => `
      <li class="bill"><div class="bill-text"><span class="bill-num">${esc(b.b)}</span>${b.law ? ` <span class="kicker">Law</span>` : ""}
        <h3><a href="#/bill/${esc(id)}">${esc(b.t || b.b)}</a></h3>${whatLine(b, id)}
        <p class="status">${esc(b.act?.t || "")}${b.act?.dt ? ` (${esc(dayYear(b.act.dt))})` : ""}</p></div>
        <div class="bill-acts">${followBtn(id)}</div></li>`).join("") || `<li class="empty">No bills match.</li>`}</ul>
    `;
  const bq = $("#bq");
  bq.addEventListener("input", (e) => { S.ui.billQ = e.target.value; const p = bq.selectionStart; viewBills().then(() => { const n = $("#bq"); n.focus(); n.setSelectionRange(p, p); }); });
}

async function viewBill(bid, params = new URLSearchParams()) {
  await loadBills();
  const b = S.bills[bid];
  const up = S.core.upcoming.find((c) => c.bid === bid);
  if (!b && !up) { main.innerHTML = `<section class="sign"><h1>Bill not found</h1><p>${esc(labelFromId(bid))} isn’t in the records yet. Bills appear once they’re scheduled or voted on.</p></section>`; return; }
  const x = b || { b: up.b, t: up.t, w: up.w, was: up.was, pts: [], rolls: [] };
  const label = x.b || labelFromId(bid);
  const R = repsFor(S.loc?.district);
  const lawNo = x.law && /Public Law No:\s*([\d-]+)/.exec(x.act?.t || "");
  const replacedDate = x.rep?.date;
  main.innerHTML = `
    <section class="sign bill-hero" aria-labelledby="h1">
      <p style="margin:0 0 8px;font-family:var(--display);font-weight:800;color:#fff">${esc(label)}${lawNo ? `, Public Law ${esc(lawNo[1])}` : ""}</p>
      <h1 id="h1">${esc(x.t || label)}</h1>
      ${x.w ? `<p>${esc(x.w)}</p>` : `<p>The Congressional Research Service hasn’t published a summary of ${x.outdated ? "the current text" : "this bill"} yet.</p>`}
    </section>
    ${x.w ? `<p class="facts" style="margin-top:-12px">${x.pl === "text" ? "Written with AI from the bill’s text." : x.pl === "title" ? "Written with AI from the bill’s official title." : x.pl ? "Written with AI from the official summary." : "From the official summary."} <a href="#full" data-act="full">Full explanation</a></p>` : ""}
    <div class="facts">${x.act?.t ? `<span>Latest: <b>${esc(x.act.t)}</b>${x.act.dt ? ` ${esc(dayYear(x.act.dt))}` : ""}</span>` : ""}
      ${up ? `<span>Status: <b>${esc(up.status)}</b></span>` : ""}${x.sp ? `<span>Sponsor: ${esc(x.sp)}</span>` : ""}${x.intro ? `<span>Introduced ${esc(dayYear(x.intro))}</span>` : ""}</div>
    ${x.was ? `<section class="replaced" aria-labelledby="reph"><h2 id="reph">Not the bill that was introduced</h2>
      <p style="margin:0">Introduced as the ${esc(x.was)}. ${x.rep ? `The ${esc(x.rep.chamber)} replaced its text on ${esc(dayYear(replacedDate))} (${esc(x.rep.label)}).` : "Its text was later replaced."}</p></section>` : ""}
    <div class="two">
      <div class="main">
        ${x.pts?.length ? `<section aria-labelledby="pth" style="margin-bottom:36px"><div class="sign-small"><h2 id="pth">What it does</h2></div>
          <ul class="points">${x.pts.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>${x.src ? `<p class="src">Summary: ${esc(x.src)}.</p>` : ""}</section>` : ""}
        <section aria-labelledby="rch" style="margin-bottom:36px"><div class="sign-small"><h2 id="rch">Recorded votes</h2></div>
          ${x.rolls?.length ? `<ul class="road-steps">${x.rolls.slice().reverse().map((r) => {
            const t = r.tot || {}, tot = (t.yea || 0) + (t.nay || 0) || 1;
            const bp = r.bp ? Object.entries(r.bp).map(([p, v]) => `${{ D: "Democrats", R: "Republicans", I: "independents", Democratic: "Democrats", Republican: "Republicans", Independent: "independents" }[p] || p} ${v.yea}–${v.nay}`).join(", ") : "";
            return `<li><span class="date">${esc(day(r.dt))}<br>${esc(r.dt.slice(0, 4))}</span><div>
              <b style="color:var(--chalk)">${r.ch === "s" ? "Senate" : "House"}: ${esc(r.q || "")}</b><br>${esc(r.res || "")}
              <div class="split" role="img" aria-label="${t.yea} yes, ${t.nay} no"><i class="y" style="width:${(t.yea / tot) * 100}%"></i><i class="n" style="width:${(t.nay / tot) * 100}%"></i></div>
              <span class="kicker">${esc(bp)}</span>
              <div class="yours" data-roll="${esc(r.id)}"></div></div></li>`; }).join("")}</ul>
            ` : `<p class="empty">No recorded votes yet.${up ? " It’s on the schedule." : ""}</p>`}
        </section>
        <section aria-labelledby="fullh" id="full" style="margin-bottom:36px">
          <details class="fullbox" ${params.get("full") ? "open" : ""}>
            <summary><span class="sign-small" style="margin-bottom:0"><h2 id="fullh">Full explanation</h2></span></summary>
            <div class="fulltext" id="fulltext"><p class="kicker">Loading…</p></div>
          </details>
        </section>
        <section aria-labelledby="lbh" id="lobby"></section>
      </div>
      <aside>
        ${S.sb ? `<div class="panel"><h2>Follow</h2>${followBtn(bid)}</div>` : ""}
        <div class="panel"><h2>${up?.status === "Coming up" || up?.status?.startsWith("Expected") ? "Tell them before the vote" : "Tell them what you think"}</h2>
          ${S.loc ? `<button class="btn go" type="button" data-billmsg="${esc(bid)}">Write a message</button>` : `<p style="font-size:15.5px"><a href="#/">Add your address</a> first.</p>`}</div>
        ${x.url ? `<div class="panel"><a href="${esc(x.url)}" rel="noopener" target="_blank">Full text on Congress.gov</a></div>` : ""}
      </aside>
    </div>`;
  const msgBtn = main.querySelector("[data-billmsg]");
  if (msgBtn) msgBtn.addEventListener("click", () => openComposer({ bid, label, title: x.t, before: !!(up && (up.status === "Coming up" || up.status.startsWith("Expected"))), people: [...R.sens, ...(R.rep ? [R.rep] : [])] }));

  // Your members' votes on each roll call (from the official vote files).
  if (S.loc && x.rolls?.length) {
    for (const r of x.rolls) {
      const [ch, cong, sess, n] = r.id.split("-");
      getJSON(`votes/${ch}/${cong}-${sess}-${n}.json`).then((v) => {
        const mine = ch === "senate" ? R.sens : R.rep ? [R.rep] : [];
        const pos = Object.fromEntries((v.positions || []).map((p) => [p.id, p.vote]));
        const cells = mine.map((m) => { const c = pos[m.id]; return c ? `${esc(honor(m))}: <span class="cast ${castClass(c)}">${esc(c)}</span>` : ""; }).filter(Boolean);
        const el = main.querySelector(`[data-roll="${CSS.escape(r.id)}"]`);
        if (el && cells.length) el.innerHTML = `<p style="margin:6px 0 0;font-size:15.5px">${cells.join("&ensp;")}</p>`;
      }).catch(() => {});
    }
  }
  // Full official summary, from the bill's own file.
  getJSON(`bills/${bid}.json`).then((f) => {
    const el = $("#fulltext"); if (!el) return;
    let txt = (f.summary || "").replace(/^The following analysis is based on[^.]*\.\s*/i, "");
    for (const t of [f.current_title, f.short_title, f.title, x.t]) if (t && txt.startsWith(t)) { txt = txt.slice(t.length).trim(); break; }
    el.innerHTML = txt
      ? `${f.summary_outdated ? `<p class="kicker">This summary describes an earlier version of the bill, before its text was replaced.</p>` : ""}
         ${txt.split(/(?<=\.)\s+(?=[A-Z(])/).reduce((acc, sent, i) => { if (i % 3 === 0) acc.push([]); acc[acc.length - 1].push(sent); return acc; }, []).map((g) => `<p>${esc(g.join(" "))}</p>`).join("")}
         <p class="src">Congressional Research Service, via Congress.gov${f.summary_version ? `. Describes the version: ${esc(f.summary_version)}` : ""}.</p>`
      : `<p class="kicker">There’s no official summary of this bill yet. ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">Read the bill on Congress.gov</a>.` : ""}</p>`;
    if (params.get("full")) $("#full").scrollIntoView({ behavior: "smooth", block: "start" });
  }).catch(() => { const el = $("#fulltext"); if (el) el.innerHTML = `<p class="kicker">No official summary yet.</p>`; });
  // Lobbying on this bill.
  getJSON(`lobbying/${bid}.json`).then((L) => {
    const g = (L.groups_shown || []).slice(0, 5);
    if (!g.length) return;
    $("#lobby").innerHTML = `<div class="sign-small"><h2 id="lbh">Who lobbied on it</h2></div>
      <ul class="pacs">${g.map((x) => `<li><span>${esc(x.display_name || x.client)}</span><span class="num">${x.latest_report_amount != null ? money(x.latest_report_amount) : ""}</span></li>`).join("")}</ul>
      <p class="src">Groups naming this bill in lobbying reports (lda.gov). Each amount is that report’s total, across all issues.</p>`;
  }).catch(() => {});
}

async function viewAccount(params) {
  if (!S.sb) {
    main.innerHTML = `<section class="sign"><h1>Your account</h1><p>Accounts aren’t switched on yet. Your location is saved on this device in the meantime.</p></section>`;
    return;
  }
  if (!S.user) {
    main.innerHTML = `<section class="sign" aria-labelledby="h1"><h1 id="h1">Sign in</h1><p>No password. We’ll email you a link.</p></section>
      <form class="area" id="signin" style="margin:0 4px">
        <div class="field"><label for="em">Email address</label><input id="em" type="email" autocomplete="email" required></div>
        <div class="row-btns" style="margin-top:12px"><button class="btn go" type="submit">Send link</button></div>
        
        <p id="signin-msg" role="status"></p></form>`;
    $("#signin").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("#em").value.trim();
      store.set("next", params.get("next") || "#/account");
      const { error } = await S.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
      $("#signin-msg").innerHTML = error ? `<span class="msg-err">That didn’t send: ${esc(error.message)}</span>` : `<b style="color:var(--chalk)">Check your email.</b>`;
    });
    return;
  }
  await loadBills();
  const fl = [...S.follows].sort();
  main.innerHTML = `
    <section class="sign" aria-labelledby="h1"><h1 id="h1">Your account</h1><p>Signed in as ${esc(S.user.email)}.</p></section>
    <div class="two"><div class="main">
      <section aria-labelledby="fh"><div class="sign-small"><h2 id="fh">Bills you follow</h2></div>
        ${fl.length ? `<ul class="bills">${fl.map((id) => { const b = S.bills[id] || S.core.upcoming.find((c) => c.bid === id) || {};
          const old = congressOf(id) && congressOf(id) < S.core.congress && !b.law;
          return `<li class="bill"><div class="bill-text"><span class="bill-num">${esc(b.b || labelFromId(id))}</span>
            <h3><a href="#/bill/${esc(id)}">${esc(b.t || labelFromId(id))}</a></h3>${old ? `<p class="kicker">This bill ended with the ${ordinal(congressOf(id))} Congress without becoming law.</p>` : b.w ? `<p class="what">${esc(b.w)}</p>` : ""}</div>
            <div class="bill-acts">${followBtn(id)}</div></li>`; }).join("")}</ul>` : `<p class="empty">No bills yet.</p>`}
      </section></div>
      <aside>
        <div class="panel"><h2>Your location</h2><p>${S.loc ? esc(districtName(S.loc.district)) + (S.loc.zip ? ` (ZIP ${esc(S.loc.zip)})` : "") : "Not set."}</p><a class="btn small" href="#/">Change</a></div>
        <div class="panel"><h2>Daily digest</h2>
          <button class="btn small" type="button" id="digest" aria-pressed="${S.digest}">${S.digest ? "Digest on" : "Digest off"}</button></div>
        <div class="panel"><div class="row-btns"><button class="btn small" type="button" id="out">Sign out</button>
          <button class="btn small" type="button" id="del">Delete my account</button></div>
          </div>
      </aside></div>`;
  $("#digest").addEventListener("click", async () => { S.digest = !S.digest; await saveProfile(); render(); });
  $("#out").addEventListener("click", async () => { await S.sb.auth.signOut(); location.hash = "#/"; });
  $("#del").addEventListener("click", async () => {
    if (!confirm("Delete your account? Your email, location and followed bills are removed and can’t be recovered.")) return;
    const { error } = await S.sb.rpc("delete_me");
    if (error) { toast("Couldn’t delete the account: " + error.message); return; }
    await S.sb.auth.signOut(); toast("Account deleted."); location.hash = "#/";
  });
}

// ---------------------------------------------------------------- router
async function render() {
  const raw = (location.hash.includes("access_token=") || location.hash.includes("error=") ? "" : location.hash.replace(/^#/, "")) || "/";
  const [path, qs] = raw.split("?");
  const parts = path.split("/").filter(Boolean);
  const params = new URLSearchParams(qs || "");
  const nav = parts[0] === "money" ? "money" : parts[0] === "bills" || parts[0] === "bill" ? "bills" : parts[0] === "account" ? "" : "home";
  document.querySelectorAll("[data-nav]").forEach((a) => { if (a.dataset.nav !== nav) a.removeAttribute("aria-current"); else a.setAttribute("aria-current", "page"); });
  const titles = { home: "Your Congress", money: "Money in Congress", bills: "Bills" };
  try {
    if (parts[0] === "money") viewMoney(parts[1]);
    else if (parts[0] === "bills") await viewBills();
    else if (parts[0] === "bill" && parts[1]) await viewBill(parts[1], params);
    else if (parts[0] === "account") await viewAccount(params);
    else viewHome();
    document.title = `Solon Watch: ${titles[nav] || "Your account"}`;
  } catch (e) {
    console.error(e);
    main.innerHTML = `<section class="sign"><h1>Something didn’t load</h1><p>Part of the public record didn’t download. Check your connection and reload the page.</p></section>`;
  }
}

// One delegated click handler for buttons drawn by the views.
document.addEventListener("click", (e) => {
  const t = e.target.closest("button, a");
  if (!t || !main.contains(t) && !dlg.contains(t)) return;
  const act = t.dataset.act;
  if (act === "map") { S.ui.mapOpen = !S.ui.mapOpen || t.classList.contains("tab"); render(); }
  else if (act === "map-close") { S.ui.mapOpen = false; render(); }
  else if (act === "full") { e.preventDefault(); const d = $("#full details"); if (d) { d.open = true; $("#full").scrollIntoView({ behavior: "smooth" }); } }
  else if (act === "use-pin" && S.ui.pin?.code) { setLocation(S.ui.pin.code, "", ""); render(); window.scrollTo({ top: 0, behavior: "smooth" }); }
  else if (t.dataset.follow) toggleFollow(t.dataset.follow);
  else if (t.dataset.more) { S.ui.showAll[t.dataset.more] = true; render(); }
  else if (t.dataset.msg) { const m = byId()[t.dataset.msg]; openComposer({ label: "", title: "", before: false, people: [m], generic: true }); }
  else if (t.dataset.before) {
    const c = S.core.upcoming.find((u) => u.bid === t.dataset.before);
    const R = repsFor(S.loc?.district);
    if (!S.loc) { toast("Set your location first, at the top of the page."); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    const first = c.ch === "h" ? (R.rep ? [R.rep] : []) : R.sens;
    const later = c.ch === "h" ? R.sens : (R.rep ? [R.rep] : []);
    openComposer({ bid: c.bid, label: c.b, title: c.t, before: true, people: [...first, ...later] });
  }
});

function notice() {
  const n = $("#notice");
  if (S.core.congress === 119 && new Date() < new Date("2027-01-04T00:00:00")) {
    n.innerHTML = `<p>January 3: the new Congress starts. Members, maps and bill numbers change, and bills that haven’t passed end.</p>`;
    n.hidden = false;
  }
}

(async function start() {
  try { S.core = await getJSON("app/core.json"); }
  catch { main.innerHTML = `<section class="sign"><h1>Something didn’t load</h1><p>The public record didn’t download. Check your connection and reload the page.</p></section>`; return; }
  notice();
  await initAuth();
  if (!S.sb) $("#acct-link").hidden = true;
  window.addEventListener("hashchange", () => { render(); main.focus({ preventScroll: true }); if (!location.hash.startsWith("#/money/")) window.scrollTo(0, 0); });
  await render();
})();
