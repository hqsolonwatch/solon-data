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
  core: null, bills: null, geo: null,
  loc: store.get("loc", null),            // { district, zip }
  ui: { mapOpen: false, zoom: 1, pin: null, zipMsg: "", showAll: {}, money: { ch: "s", party: "all", sort: "r", q: "" } },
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
async function loadGeo() { if (!S.geo) S.geo = await getJSON("app/geo.json"); return S.geo; }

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
  const on = S.follows.has(bid);
  return `<button class="btn small" type="button" data-follow="${esc(bid)}" aria-pressed="${on}">${on ? "Following" : "Follow"}</button>`;
};

function setLocation(code, zip) {
  S.loc = { district: code, zip: zip || "" };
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
      <label class="kicker" for="why">${generic ? "What you want them to know" : "Why it matters to you (optional, goes in the message)"}</label>
      <textarea id="why" rows="2" style="min-height:70px" placeholder="In your own words."></textarea>
      <label class="kicker" for="draft" style="display:block;margin-top:12px">Your message. Edit anything. It’s saved on this device until you send it.</label>
      <textarea id="draft"></textarea>
      <div class="howto">
        <p><b>How sending works.</b> Each office only accepts messages through its own website, and other sites can’t fill in its form. So:</p>
        <ol><li>Tap a button below. Your message is copied and the office’s page opens in a new tab.</li>
          <li>Fill in your name and address on their form (offices check that you live in their district).</li>
          <li>Paste your message into the message box: long-press and choose Paste on a phone, or Ctrl+V (⌘V on a Mac).</li></ol>
      </div>
      <ul class="send-list">${people.map((m) => `
        <li><span><b style="color:var(--chalk)">${esc(honor(m))}</b><br><span class="kicker">${m.ph ? `Or call <a href="tel:${esc(m.ph)}">${esc(m.ph)}</a>` : ""}${m.web ? `${m.ph ? ". " : ""}<a href="${esc(m.web)}" target="_blank" rel="noopener">Website</a>` : ""}</span>
            <span class="sent-note kicker" data-note="${esc(m.id)}" role="status"></span></span>
          <button class="btn go small" type="button" data-send="${esc(m.id)}">${m.fv ? "Copy message, open contact form" : "Copy message, open contact page"}</button></li>`).join("")}
      </ul>
      <p class="src">Solon Watch doesn’t see, store or send your message.</p>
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
      ? `<br><b style="color:var(--reflect)">Copied.</b> Paste it into the message box on ${esc(honor(m))}’s page.`
      : `<br><b style="color:var(--lane)">Copy didn’t work here.</b> The message is selected above: copy it, then paste it on their page.`;
  }));
  dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());
  dlg.showModal();
}

// ---------------------------------------------------------------- shared pieces
function personRow(m) {
  return `<li><span class="chamber ${m.ch}" aria-hidden="true">${m.ch === "s" ? "S" : "H"}</span>
    <span><span class="who">${esc(m.n)}</span><br><span class="sub">${m.ch === "s" ? "Senator" : "Representative"}, <span class="party ${m.p}">${PARTY[m.p]}</span></span></span></li>`;
}
function whatLine(x) {
  return `${x.w ? `<p class="what">${esc(x.w)}</p>` : `<p class="what" style="color:var(--muted)">No plain-English summary from the Congressional Research Service yet.</p>`}${x.was ? `<span class="was">Introduced as the ${esc(x.was)}</span>` : ""}`;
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
    <section class="sign" aria-labelledby="h1">
      <button class="tab" type="button" data-act="map">${code ? esc(code) : "Find yours"}</button>
      <h1 id="h1">Your Congress</h1>
      <p>${code ? `${esc(districtName(code))}. ${R.sens.length ? "Two senators and one House member" : "One House member"} speak for you.` : "Enter your ZIP code or drop a pin to see who speaks for you in Congress."}</p>
      <form class="where" id="zipform">
        <div class="field"><label for="zip">ZIP code</label>
          <input id="zip" inputmode="numeric" autocomplete="postal-code" maxlength="5" value="${esc(S.loc?.zip || "")}" required></div>
        <button class="btn go" type="submit">Find my district</button>
        <button class="btn on-sign" type="button" data-act="map" aria-expanded="${S.ui.mapOpen}">Pick on the map</button>
      </form>
      ${S.ui.zipMsg ? `<p class="msg-err" role="alert">${esc(S.ui.zipMsg)}</p>` : ""}
      ${code && S.loc?.zip ? `<p style="font-size:16px"><button class="linkish" type="button" data-act="map">ZIP codes can cross district lines. Check your exact spot on the map.</button></p>` : ""}
    </section>`;

  const map = S.ui.mapOpen ? `
    <section class="map" aria-labelledby="maph">
      <div class="map-head"><h2 id="maph">Drop a pin anywhere</h2>
        <div class="map-tools"><span class="zoom">${Math.round(S.ui.zoom * 10) / 10}×</span>
          <button class="icon-btn" type="button" data-act="zoom-out" aria-label="Zoom out">−</button>
          <button class="icon-btn" type="button" data-act="zoom-in" aria-label="Zoom in">+</button>
          <button class="icon-btn" type="button" data-act="map-close" aria-label="Close map">×</button></div></div>
      <div class="map-body">
        <div class="map-view" id="mapview">
          <div class="map-canvas" style="width:${Math.round(S.ui.zoom * 100)}%">
            <img src="${DATA}app/districts.svg" alt="" draggable="false">
            <button class="map-hit" type="button" id="maphit" aria-label="Place a pin on the map. You can also type a ZIP code above."></button>
            <svg viewBox="0 0 960 600" aria-hidden="true"><path d="${esc(pin?.path || "")}" fill="#8fdcb4" fill-opacity=".3" stroke="#e8b923" stroke-width="${(1.6 / Math.sqrt(S.ui.zoom)).toFixed(2)}" stroke-linejoin="round"/></svg>
            ${pin ? `<span class="pin" style="left:${pin.x * 100}%;top:${pin.y * 100}%"></span>` : ""}
          </div>
        </div>
        <div class="map-side" aria-live="polite">
          ${!S.geo ? `<p class="kicker">Loading the map…</p>` : pin?.code ? `
            <span class="code">${esc(pin.code)}</span><h3>${esc(districtName(pin.code))}</h3>
            <ul class="people">${pinPeople.map(personRow).join("")}${pinPeople.some((m) => m.ch === "h") ? "" : `<li><span class="chamber h">H</span><span><span class="who">Vacant seat</span><br><span class="sub">Filled by a special election</span></span></li>`}</ul>
            ${pp != null ? `<p class="kicker">District shape score (Polsby-Popper): <b class="num" style="color:var(--chalk)">${pp.toFixed(2)}</b>. A circle scores 1.</p>` : ""}
            <div class="row-btns"><button class="btn go" type="button" data-act="use-pin">Use this location</button></div>` : pin ? `
            <h3>No House district there</h3><p class="kicker">That spot is outside the 50 states’ House districts. Try another.</p>` : `
            <h3>Pick a spot</h3><p class="kicker">Click or tap the map to see who represents that place. Zoom in to place a pin inside a city.</p>`}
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
          ${lv ? `<p style="margin:0"><span class="cast ${castClass(lv.c)}">${esc(lv.c)}</span> on ${billHeading(lv, lv.bid, lv.b)}. ${esc(lv.r)}, ${esc(day(lv.dt))}.</p>${whatLine(lv)}` : `<p class="what">No bill votes recorded yet.</p>`}</div>
        <div><p class="kicker">Raised this cycle: <b class="num" style="color:var(--chalk)">${esc(short(m.r))}</b></p>
          ${m.sh ? `<div class="mix" role="img" aria-label="${m.sh[0]}% from donors giving $200 or less, ${m.sh[1]}% from larger donors, ${m.sh[2]}% from PACs and parties"><span style="width:${m.sh[0]}%"></span><span style="width:${m.sh[1]}%"></span><span style="width:${m.sh[2]}%"></span></div>
          <p class="mix-key">${m.sh[0]}% small donors, ${m.sh[1]}% large donors, ${m.sh[2]}% PACs</p>` : `<p class="mix-key">Donor breakdown not filed yet.</p>`}</div>
        <div class="row-btns">
          <button class="btn go small" type="button" data-msg="${esc(m.id)}">Send a message</button>
          <a class="btn small" href="#/money/${esc(m.id)}">Money</a></div>
      </article>`; }).join("")}
      ${R.rep ? "" : `<article class="rep"><div class="rep-id"><span class="chamber h">H</span><div><h3>Vacant seat</h3><p class="role">U.S. Representative, ${esc(code)}</p></div></div><p class="what">This seat is empty until a special election fills it.</p></article>`}
    </section>` : "";

  const up = S.core.upcoming;
  const coming = `
    <div class="two">
      <section class="main" aria-labelledby="ahead">
        <div class="sign-small"><h2 id="ahead">Coming up for a vote</h2></div>
        ${up.length ? `<ul class="bills">${up.slice(0, S.ui.showAll.up ? 99 : 6).map((c) => `
          <li class="bill"><div class="bill-text">
            <span class="bill-num">${esc(c.b)}</span> <span class="kicker">${c.ch === "h" ? "House floor" : "Senate floor"}</span>
            <h3><a href="#/bill/${esc(c.bid)}">${esc(c.t || c.b)}</a></h3>
            ${whatLine(c)}
            <p class="status">${c.status === "Coming up" ? "<b>Coming up</b>" : esc(c.status)}${c.week ? `, week of ${esc(day(c.week))}` : ""}</p></div>
            <div class="bill-acts">
              ${c.status === "Coming up" || c.status.startsWith("Expected") ? `<button class="btn go small" type="button" data-before="${esc(c.bid)}" data-ch="${c.ch}">Message before the vote</button>` : ""}
              ${followBtn(c.bid)}</div></li>`).join("")}</ul>${up.length > 6 && !S.ui.showAll.up ? `<button class="btn small more" type="button" data-more="up">Show all ${up.length} bills on the schedule</button>` : ""}` : `<p class="empty">Nothing is scheduled yet. Congress posts floor schedules the week before votes.</p>`}
      </section>
      <aside>
        <div class="panel"><h2>Follow bills, get one email a day</h2>
          <p>Follow any bill and Solon Watch sends a daily digest when something happens to it: scheduled, voted on, changed or signed. Free.</p>
          ${S.user ? `<a class="btn small" href="#/account">Manage your bills (${S.follows.size})</a>` : `<a class="btn go small" href="#/account">Sign in with your email</a>`}</div>
        <div class="panel"><h2>Where the numbers come from</h2>
          <p style="font-size:15.5px">Votes: official roll calls from senate.gov and clerk.house.gov. Money: the Federal Election Commission. Bill summaries: the Congressional Research Service. Updated every morning.</p></div>
      </aside>
    </div>`;

  const week = S.core.week;
  const sRows = week.filter((w) => w.ch === "s"), hRows = week.filter((w) => w.ch === "h");
  const castCell = (m, id) => { const v = m?.wk?.[id] || (m ? "—" : ""); return `<td><span class="cast ${castClass(v)}">${esc(v)}</span></td>`; };
  const billCell = (w) => `<td><span class="bill-num">${esc(w.b)}</span> <a class="t" href="#/bill/${esc(w.bid)}" style="color:var(--chalk);text-decoration:none">${esc(w.t || "")}</a>${whatLine(w)}</td>`;
  const table = (all, cols, cells, label, key) => { const rows = all.slice(0, S.ui.showAll[key] ? 999 : 8); return all.length ? `<div class="scroll"><table><caption class="sr">${label}</caption>
      <thead><tr><th scope="col">Bill</th><th scope="col">Date</th>${cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}<th scope="col">Result</th></tr></thead>
      <tbody>${rows.map((w) => `<tr>${billCell(w)}<td class="num" style="white-space:nowrap">${esc(day(w.dt))}</td>${cells(w)}<td style="white-space:nowrap">${esc(w.res)}</td></tr>`).join("")}</tbody></table></div>${all.length > rows.length ? `<button class="btn small more" type="button" data-more="${key}">Show all ${all.length} ${label.split(" ")[0]} bill votes</button>` : ""}`
    : `<p class="empty">No bill votes in the last two weeks.</p>`; };
  const votes = `
    <section class="tables" aria-labelledby="votesh">
      <div class="sign-small"><h2 id="votesh">How they voted, last two weeks</h2></div>
      <h3 class="table-title"><span class="chamber s" aria-hidden="true">S</span>Senate</h3>
      ${table(sRows, code ? R.sens.map((m) => lastName(m.n)) : [], (w) => code ? R.sens.map((m) => castCell(m, w.id)).join("") : "", "Senate bill votes", "s")}
      <h3 class="table-title"><span class="chamber h" aria-hidden="true">H</span>House</h3>
      ${table(hRows, code ? [R.rep ? lastName(R.rep.n) : "Vacant"] : [], (w) => code ? castCell(R.rep, w.id) : "", "House bill votes", "h")}
      <p class="src">Bill votes only (passage and final votes). Records as of ${esc(dayYear(S.core.asof))}.</p>
    </section>`;

  main.innerHTML = hero + map + reps + coming + votes;

  $("#zipform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const z = $("#zip").value.replace(/\D/g, "").slice(0, 5);
    if (!/^\d{5}$/.test(z)) { S.ui.zipMsg = "Enter a 5-digit ZIP code."; return render(); }
    S.ui.zipMsg = "";
    try { await loadGeo(); } catch { S.ui.zipMsg = "The ZIP code lookup didn’t load. Check your connection and try again."; return render(); }
    const i = S.geo.zips[z];
    if (!i) { S.ui.zipMsg = "That ZIP code isn’t in a voting House district. Washington, D.C., and the territories have a non-voting delegate. Try the map."; return render(); }
    setLocation(S.geo.codes[i - 1], z); render();
  });
  const hit = $("#maphit");
  if (hit) hit.addEventListener("click", (e) => {
    const r = hit.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
    const g = S.geo; if (!g) return;
    const y = Math.floor(fy * g.h), x = Math.floor(fx * g.w);
    let code = null;
    if (y >= 0 && y < g.h) { const row = g.rows[y]; let pos = 0; for (let i = 0; i < row.length; i += 2) { pos += row[i + 1]; if (x < pos) { code = row[i] ? g.codes[row[i] - 1] : null; break; } } }
    S.ui.pin = { x: fx, y: fy, code, path: code ? g.paths[g.codes.indexOf(code)] : "" };
    const view = $("#mapview"), keep = view ? [view.scrollLeft, view.scrollTop] : null;
    render();
    if (keep && $("#mapview")) [$("#mapview").scrollLeft, $("#mapview").scrollTop] = keep;
  });
}

function zoomMap(f) {
  const view = $("#mapview");
  const old = S.ui.zoom, next = Math.min(8, Math.max(1, old * f));
  if (next === old) return;
  const cx = view ? (view.scrollLeft + view.clientWidth / 2) / (view.scrollWidth) : .5;
  const cy = view ? (view.scrollTop + view.clientHeight / 2) / (view.scrollHeight) : .5;
  S.ui.zoom = next; render();
  const v = $("#mapview");
  if (v) { v.scrollLeft = cx * v.scrollWidth - v.clientWidth / 2; v.scrollTop = cy * v.scrollHeight - v.clientHeight / 2; }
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
      <p>What every senator and House member raised for the ${esc(String(S.core.cycle - 1))}–${esc(String(S.core.cycle))} election cycle, from their campaigns’ reports to the Federal Election Commission.</p></section>
    <div class="tiles">
      <div class="tile"><div class="big">${short(sum(sen, (m) => m.r))}</div><div class="lbl">raised by ${sen.length} senators</div></div>
      <div class="tile"><div class="big">${short(sum(hou, (m) => m.r))}</div><div class="lbl">raised by ${hou.length} House members${hou.length > 435 ? ", including delegates" : ""}</div></div>
      <div class="tile"><div class="big">${small}%</div><div class="lbl">of direct contributions came from donors giving $200 or less</div></div>
    </div>
    <div class="filters">
      <div class="seg" role="tablist" aria-label="Who to show">${tab("s", "Senate")}${tab("h", "House")}${S.loc ? tab("mine", "Your members, " + esc(S.loc.district)) : ""}</div>
      <div class="field"><label for="party">Party</label><select id="party">
        ${[["all", "All parties"], ["D", "Democrats"], ["R", "Republicans"], ["I", "Independents"]].map(([v, l]) => `<option value="${v}" ${M.party === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="field"><label for="sort">Sort by</label><select id="sort">
        ${[["r", "Most raised"], ["c", "Most cash on hand"], ["small", "Highest small-donor share"], ["pac", "Highest PAC share"]].map(([v, l]) => `<option value="${v}" ${M.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="field" style="flex:1 1 220px"><label for="q">Find a member</label><input id="q" type="search" value="${esc(M.q)}" placeholder="Name or state, like Ossoff or TX"></div>
    </div>
    <div class="money">
      <section class="list" aria-label="Members">
        <div class="list-head"><span>#</span><span>Member</span><span class="r">Raised</span><span class="r m">${head}</span></div>
        <div class="list-scroll">${list.length ? list.map((m, i) => `
          <button class="list-row" type="button" data-pick="${esc(m.id)}" aria-pressed="${chosen && chosen.id === m.id}">
            <span class="num" style="color:var(--muted);font-size:15px">${i + 1}</span>
            <span style="min-width:0"><span class="nm">${esc(m.n)}</span><span class="sub"><span class="party ${m.p}">${m.p}</span>, ${esc(m.ch === "s" ? STATES[m.st] || m.st : m.d)}</span></span>
            <span class="num r" style="color:var(--chalk)">${short(m.r)}</span><span class="num r m">${metric(m)}</span></button>`).join("") : `<p class="empty" style="padding:16px">No members match.</p>`}</div>
        <p class="src" style="padding:0 16px 12px">${list.length} ${list.length === 1 ? "member" : "members"} shown</p>
      </section>
      <aside class="detail" aria-live="polite">${chosen ? moneyDetail(chosen) : `<p class="kicker">Pick a member to see where their money comes from.</p>`}</aside>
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
    <div class="figs"><div><span class="kicker">Raised</span><br><span class="big">${m.r != null ? money(m.r) : "—"}</span></div>
      <div><span class="kicker">Cash on hand</span><br><span class="big">${m.c != null ? money(m.c) : "—"}</span></div></div>
    <h3 style="font-size:var(--step-1);margin-bottom:8px">Who gave</h3>
    ${mix.length ? mix.map(([l, p, c]) => `<div style="display:flex;justify-content:space-between;font-size:15.5px"><span>${l}</span><b class="num">${p}%</b></div><div class="bar"><i style="width:${p}%;background:${c}"></i></div>`).join("") : `<p class="kicker">Donor breakdown not filed yet.</p>`}
    ${m.hs != null ? `<p class="kicker">${m.hs}% of itemized money from individuals came from ${esc(STATES[m.st] || m.st)}.</p>` : ""}
    ${m.pacs?.length ? `<h3 style="font-size:var(--step-1);margin:16px 0 0">Largest PAC gifts</h3><ul class="pacs">${m.pacs.map(([n, a]) => `<li><span>${esc(n)}</span><span class="num">${money(a)}</span></li>`).join("")}</ul>` : ""}
    <p class="kicker" style="margin-top:12px">Latest bill vote</p>
    ${lv ? `<p style="margin:0"><span class="cast ${castClass(lv.c)}">${esc(lv.c)}</span> on ${billHeading(lv, lv.bid, lv.b)}. ${esc(lv.r)}, ${esc(day(lv.dt))}.</p>${whatLine(lv)}` : `<p class="what">No bill votes recorded yet.</p>`}
    <div class="row-btns" style="margin-top:16px"><button class="btn go" type="button" data-msg="${esc(m.id)}">Send ${esc(honor(m))} a message</button></div>
    <p class="src">Federal Election Commission filings${m.end ? " through " + esc(m.end) : ""}${m.cmte ? `, committee ${esc(m.cmte)}` : ""}. Votes: official roll calls.</p>`;
}

async function viewBills() {
  await loadBills();
  const q = (S.ui.billQ || "").trim().toLowerCase();
  const rows = Object.entries(S.bills).filter(([id]) => congressOf(id) === S.core.congress)
    .filter(([id, b]) => !q || (b.b || "").toLowerCase().replace(/\s/g, "").includes(q.replace(/\s/g, "")) || (b.t || "").toLowerCase().includes(q) || (b.w || "").toLowerCase().includes(q) || (b.was || "").toLowerCase().includes(q))
    .sort((a, b) => (b[1].act?.dt || "").localeCompare(a[1].act?.dt || "")).slice(0, 60);
  main.innerHTML = `
    <section class="sign" aria-labelledby="h1"><h1 id="h1">Bills</h1>
      <p>Every bill Solon Watch tracks: the name it has now, what it actually does, and where it stands.</p></section>
    <div class="filters"><div class="field" style="flex:1 1 320px"><label for="bq">Search by number, name or topic</label>
      <input id="bq" type="search" value="${esc(S.ui.billQ || "")}" placeholder="H.R. 2347, farm bill, permits"></div></div>
    <ul class="bills" style="margin:0 4px">${rows.map(([id, b]) => `
      <li class="bill"><div class="bill-text"><span class="bill-num">${esc(b.b)}</span>${b.law ? ` <span class="kicker">Law</span>` : ""}
        <h3><a href="#/bill/${esc(id)}">${esc(b.t || b.b)}</a></h3>${whatLine(b)}
        <p class="status">${esc(b.act?.t || "")}${b.act?.dt ? ` (${esc(dayYear(b.act.dt))})` : ""}</p></div>
        <div class="bill-acts">${followBtn(id)}</div></li>`).join("") || `<li class="empty">No bills match.</li>`}</ul>
    <p class="src" style="margin-left:4px">Showing up to 60, most recent action first.</p>`;
  const bq = $("#bq");
  bq.addEventListener("input", (e) => { S.ui.billQ = e.target.value; const p = bq.selectionStart; viewBills().then(() => { const n = $("#bq"); n.focus(); n.setSelectionRange(p, p); }); });
}

async function viewBill(bid) {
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
      ${x.w ? `<p>${esc(x.w)}</p>` : `<p>The Congressional Research Service hasn’t published a plain-English summary of ${x.outdated ? "the current text" : "this bill"} yet.</p>`}
    </section>
    <div class="facts">${x.act?.t ? `<span>Latest: <b>${esc(x.act.t)}</b>${x.act.dt ? ` ${esc(dayYear(x.act.dt))}` : ""}</span>` : ""}
      ${up ? `<span>Status: <b>${esc(up.status)}</b></span>` : ""}${x.sp ? `<span>Sponsor: ${esc(x.sp)}</span>` : ""}${x.intro ? `<span>Introduced ${esc(dayYear(x.intro))}</span>` : ""}</div>
    ${x.was ? `<section class="replaced" aria-labelledby="reph"><h2 id="reph">This isn’t the bill that was introduced</h2>
      <p style="margin:0">${esc(label)} was introduced as the ${esc(x.was)}. ${x.rep ? `On ${esc(dayYear(replacedDate))}, the ${esc(x.rep.chamber)} replaced its text with ${esc(x.rep.label)}` : "Its text was later replaced"}${x.t ? ` and it became the ${esc(x.t)}` : ""}. The summary above describes what it does now.</p></section>` : ""}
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
            <p class="src">Official roll calls from senate.gov and clerk.house.gov.</p>` : `<p class="empty">No recorded votes yet.${up ? " It’s on the schedule." : ""}</p>`}
        </section>
        <section aria-labelledby="lbh" id="lobby"></section>
      </div>
      <aside>
        <div class="panel"><h2>Follow this bill</h2><p style="font-size:15.5px">Get it in your daily digest whenever it’s scheduled, voted on, changed or signed.</p>${followBtn(bid)}</div>
        <div class="panel"><h2>${up?.status === "Coming up" || up?.status?.startsWith("Expected") ? "Tell them before the vote" : "Tell them what you think"}</h2>
          ${S.loc ? `<p style="font-size:15.5px">Write once and send it through each of your representatives’ official contact forms.</p>
          <button class="btn go" type="button" data-billmsg="${esc(bid)}">Write a message</button>` : `<p style="font-size:15.5px">Set your location on <a href="#/">Your Congress</a> to message your representatives.</p>`}</div>
        ${x.url ? `<div class="panel"><h2>Full text and history</h2><p style="font-size:15.5px"><a href="${esc(x.url)}" rel="noopener" target="_blank">This bill on Congress.gov</a></p></div>` : ""}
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
  // Lobbying on this bill.
  getJSON(`lobbying/${bid}.json`).then((L) => {
    const g = (L.groups_shown || []).slice(0, 5);
    if (!g.length) return;
    $("#lobby").innerHTML = `<div class="sign-small"><h2 id="lbh">Who lobbied on it</h2></div>
      <ul class="pacs">${g.map((x) => `<li><span>${esc(x.display_name || x.client)}</span><span class="num">${x.latest_report_amount != null ? money(x.latest_report_amount) : ""}</span></li>`).join("")}</ul>
      <p class="src">Groups that named this bill in federal lobbying reports (lda.gov). Amounts are each group’s latest report total, across all the issues it lobbied on.</p>`;
  }).catch(() => {});
}

async function viewAccount(params) {
  if (!S.sb) {
    main.innerHTML = `<section class="sign"><h1>Your account</h1><p>Accounts aren’t switched on yet. Your location is saved on this device in the meantime.</p></section>`;
    return;
  }
  if (!S.user) {
    main.innerHTML = `<section class="sign" aria-labelledby="h1"><h1 id="h1">Sign in</h1><p>No password. Enter your email and we’ll send a sign-in link.</p></section>
      <form class="area" id="signin" style="margin:0 4px">
        <div class="field"><label for="em">Email address</label><input id="em" type="email" autocomplete="email" required></div>
        <div class="row-btns" style="margin-top:12px"><button class="btn go" type="submit">Email me a sign-in link</button></div>
        <p class="src">Signing in saves your location and the bills you follow, and turns on the daily digest. You can delete your account any time.</p>
        <p id="signin-msg" role="status"></p></form>`;
    $("#signin").addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = $("#em").value.trim();
      store.set("next", params.get("next") || "#/account");
      const { error } = await S.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
      $("#signin-msg").innerHTML = error ? `<span class="msg-err">That didn’t send: ${esc(error.message)}</span>` : `<b style="color:var(--chalk)">Check your email.</b> The link signs you in on this device.`;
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
            <div class="bill-acts">${followBtn(id)}</div></li>`; }).join("")}</ul>` : `<p class="empty">You aren’t following any bills yet. Use Follow on any bill.</p>`}
      </section></div>
      <aside>
        <div class="panel"><h2>Your location</h2><p>${S.loc ? esc(districtName(S.loc.district)) + (S.loc.zip ? ` (ZIP ${esc(S.loc.zip)})` : "") : "Not set."}</p><a class="btn small" href="#/">Change on Your Congress</a></div>
        <div class="panel"><h2>Daily digest</h2><p style="font-size:15.5px">One email a day, only when a bill you follow moves.</p>
          <button class="btn small" type="button" id="digest" aria-pressed="${S.digest}">${S.digest ? "Digest on" : "Digest off"}</button></div>
        <div class="panel"><div class="row-btns"><button class="btn small" type="button" id="out">Sign out</button>
          <button class="btn small" type="button" id="del">Delete my account</button></div>
          <p class="src">Deleting removes your email, location and followed bills for good.</p></div>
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
    else if (parts[0] === "bill" && parts[1]) await viewBill(parts[1]);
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
  if (act === "map") { S.ui.mapOpen = !S.ui.mapOpen || t.classList.contains("tab") || t.classList.contains("linkish"); render(); if (S.ui.mapOpen) loadGeo().then(render).catch(() => {}); }
  else if (act === "map-close") { S.ui.mapOpen = false; render(); }
  else if (act === "zoom-in") zoomMap(1.6);
  else if (act === "zoom-out") zoomMap(1 / 1.6);
  else if (act === "use-pin" && S.ui.pin?.code) { setLocation(S.ui.pin.code, ""); S.ui.mapOpen = false; render(); window.scrollTo({ top: 0, behavior: "smooth" }); }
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
    n.innerHTML = `<p>The 120th Congress begins January 3. New members, new district maps in several states and new bill numbers arrive that day. Bills that haven’t passed by then end, and you’ll stop getting updates on them.</p>`;
    n.hidden = false;
  }
}

(async function start() {
  try { S.core = await getJSON("app/core.json"); }
  catch { main.innerHTML = `<section class="sign"><h1>Something didn’t load</h1><p>The public record didn’t download. Check your connection and reload the page.</p></section>`; return; }
  notice();
  await initAuth();
  window.addEventListener("hashchange", () => { render(); main.focus({ preventScroll: true }); if (!location.hash.startsWith("#/money/")) window.scrollTo(0, 0); });
  await render();
})();
