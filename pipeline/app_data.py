"""Data files for the Solon Watch web app (the app/ folder).

    data/app/core.json       every member (money, latest vote, contact), this week's bill votes
                             and how each member voted, bills coming up, district scores. Daily.
    data/app/bills.json      every saved bill: current name, what it does, name it was introduced
                             under when its text was replaced, status, and its roll calls. Daily.
    data/app/geo.json        district outlines, a lookup grid for "drop a pin" and ZIP code -> district.
                             With the district maps (monthly), or when missing.
    data/app/districts.svg   the map picture the app draws under the pin.

Everything here is built from files the other steps already saved; no web requests.
"""
import json
import logging
import math
import re
from datetime import date, timedelta
from pathlib import Path

from . import bills
from .core import LAWMAKING_TYPES, out_path, read_json

log = logging.getLogger("solon")
PARTY = {"Democrat": "D", "Republican": "R", "Independent": "I"}
VOICE = re.compile(r"passed|agreed to by voice vote", re.I)
PASSED = re.compile(r"pass|agreed|overrid|concurred|adopted", re.I)


def _write(path, obj):
    """Compact JSON: these files are loaded by phones."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def _clip(s, n):
    s = (s or "").strip()
    return s if len(s) <= n else s[:n].rsplit(" ", 1)[0].rstrip(",;") + "…"


LOW = {"of", "and", "for", "the", "to", "in", "on", "a", "an", "&"}
ACRONYMS = {"PAC", "NRSC", "DSCC", "DCCC", "NRCC", "NEA", "RTX", "IBEW", "UAW", "AFSCME", "SEIU", "NRA",
            "AIPAC", "AFL-CIO", "USA", "US", "LLC", "BAE", "AT&T", "UPS", "CVS", "IBM", "JEFF", "PLC", "LP"}


def pac_name(n):
    """FEC committee names are all capitals; make them readable."""
    n = re.sub(r"\s*\(.*?\)\s*", " ", n or "").replace("POLITICAL ACTION COMMITTEE", "PAC")
    words = []
    for i, w in enumerate(re.sub(r"\s+", " ", n).strip().split(" ")):
        core = w.upper().strip(",.")
        if core in ACRONYMS or not re.search(r"[AEIOUY]", core):
            words.append(w.upper())
        elif i and w.lower() in LOW:
            words.append(w.lower())
        else:
            words.append(w[:1].upper() + w[1:].lower())
    return _clip(" ".join(words), 52)


class Bills:
    """Bill names and summaries, read once each."""

    def __init__(self, cfg):
        self.dir = Path(cfg["output_dir"]) / "bills"
        self.cache = {}

    def get(self, bid):
        if bid not in self.cache:
            self.cache[bid] = read_json(self.dir / f"{bid}.json") or {}
        return self.cache[bid]

    def brief(self, bid, label):
        b = self.get(bid)
        if not b:
            return {"t": "", "w": "", "was": None}
        if not b.get("id"):
            b["id"] = bid
        return {"t": _clip(bills.current_title(b) or "", 110) if bills.current_title(b) != label else "",
                "w": _clip(bills.short_summary(b) or "", 240),
                "was": bills.introduced_title(b)}


def _result(v):
    t = v["totals"]
    r = v.get("result") or ""
    if re.search(r"veto overrid", r, re.I):
        word = "Veto overridden"
    elif re.search(r"veto sustain", r, re.I):
        word = "Veto sustained"
    else:
        word = "Passed" if PASSED.search(r) else "Failed"
    return f'{word} {t["yea"]}–{t["nay"]}'


def build(cfg, members, today=None):
    today = today or date.today()
    root = Path(cfg["output_dir"])
    B = Bills(cfg)
    index = (read_json(root / "votes" / "index.json") or {}).get("votes", [])
    lis = {m.get("lis"): m["bioguide"] for m in members if m.get("lis")}

    # This week's bill votes: lawmaking bills passed or failed in the last 14 days, both chambers.
    since = (today - timedelta(days=14)).isoformat()
    week, casts = [], {}
    for v in sorted(index, key=lambda v: (v["date"], v["number"]), reverse=True):
        b = v.get("bill")
        if v["date"] < since or not b or b["type"] not in LAWMAKING_TYPES or v["kind"] not in ("passage", "final_action"):
            continue
        ch = v["chamber"]
        f = read_json(root / "votes" / ch / f'{v["congress"]}-{v["session"]}-{v["number"]}.json') or {}
        week.append({"id": v["id"], "ch": ch[0], "b": b["label"], "bid": b["id"], **B.brief(b["id"], b["label"]),
                     "q": v.get("question"), "dt": v["date"], "res": _result(v)})
        for p in f.get("positions", []):
            who = p["id"] if ch == "house" else lis.get(p["id"], p["id"])
            casts.setdefault(who, {})[v["id"]] = p["vote"]

    # Bills coming up: this week's House floor schedule and bills expected on the Senate floor.
    up = read_json(root / "upcoming.json") or {}
    coming, seen = [], set()
    house = [i for i in up.get("house", []) if i["bill"]["type"] in LAWMAKING_TYPES]
    if house:
        wk = max(i.get("week_of", "") for i in house)
        start = date.fromisoformat(wk)
        over = today > start + timedelta(days=(4 - start.weekday()) % 7)
        for i in house:
            bid = i["bill"]["id"]
            if i.get("week_of") != wk or bid in seen:
                continue
            seen.add(bid)
            done = [v for v in index if v["chamber"] == "house" and (v.get("bill") or {}).get("id") == bid
                    and v["date"] >= (start - timedelta(days=1)).isoformat() and v["kind"] in ("passage", "final_action")]
            if done:
                status = _result(max(done, key=lambda v: (v["date"], v["number"])))
            else:
                act = B.get(bid).get("latest_action") or {}
                status = "Passed by voice vote" if (act.get("actionDate", "") >= wk and VOICE.search(act.get("text", ""))) \
                    else ("Not voted on" if over else "Coming up")
            br = B.brief(bid, i["bill"]["label"])
            coming.append({"bid": bid, "b": i["bill"]["label"], "ch": "h", "t": br["t"] or _clip(i.get("description"), 110),
                           "w": br["w"], "was": br["was"], "status": status, "week": wk})
    for i in up.get("senate", [])[:6]:
        bid = i["bill"]["id"]
        if bid in seen:
            continue
        seen.add(bid)
        br = B.brief(bid, i["bill"]["label"])
        coming.append({"bid": bid, "b": i["bill"]["label"], "ch": "s", "t": br["t"] or _clip(i.get("description"), 110),
                       "w": br["w"], "was": br["was"], "status": "Expected on the Senate floor", "week": None})
    order = {"Coming up": 0, "Expected on the Senate floor": 1}
    coming.sort(key=lambda c: order.get(c["status"], 2))

    # Members: money, latest bill vote, contact details, and this week's votes.
    out = []
    for m in members:
        bid_ = m["bioguide"]
        c = m.get("contact") or {}
        site = c.get("website")
        rec = {"id": bid_, "n": m.get("short_name") or m["name"], "p": PARTY.get(m["party"], "I"),
               "ch": "s" if m["chamber"] == "senate" else "h", "st": m["state"], "d": m.get("district"),
               "form": c.get("contact_form") or (site.rstrip("/") + "/contact" if site else None),
               "fv": bool(c.get("contact_form")),   # True: a known contact-form address; False: the usual /contact page
               "web": site, "ph": c.get("phone")}
        mo = read_json(root / "members" / bid_ / "money.json")
        if mo:
            su = mo.get("summary") or {}
            de = mo.get("detail") or {}
            rec.update({"r": round(su.get("receipts") or 0), "c": round(su.get("cash_on_hand") or 0),
                        "end": su.get("coverage_end"), "cmte": de.get("committee_id")})
            if de.get("types"):
                rec["sh"] = [t[1] for t in de["types"][:3]]
            hs = (de.get("donor_states") or {}).get("home_state_share")
            if hs is not None:
                rec["hs"] = hs
            pacs = sorted(mo.get("pac_contributions") or [], key=lambda p: -(p.get("total") or 0))[:4]
            rec["pacs"] = [[pac_name(p["name"]), round(p["total"])] for p in pacs if p.get("total")]
        vf = read_json(root / "members" / bid_ / "votes.json") or {}
        lv = vf.get("latest_passage_vote")
        if lv and lv.get("bill"):
            t = lv["totals"]
            ok = bool(PASSED.search(lv.get("result") or ""))
            rec["lv"] = {"b": lv["bill"]["label"], "bid": lv["bill"]["id"], **B.brief(lv["bill"]["id"], lv["bill"]["label"]),
                         "c": lv["vote"], "r": f'{"Passed" if ok else "Failed"} {t["yea"]} to {t["nay"]}', "dt": lv["date"]}
        if bid_ in casts:
            rec["wk"] = casts[bid_]
        out.append(rec)

    dist = read_json(root / "districts" / "index.json") or {}
    pp = {d["code"]: d.get("polsby_popper") for d in dist.get("districts", [])}
    _write(out_path(cfg, "app", "core.json"), {
        "asof": today.isoformat(), "congress": cfg["congress"], "cycle": cfg["election_cycle"],
        "members": out, "week": week, "upcoming": coming, "pp": pp})

    # Every saved bill, for bill pages and followed-bill digests.
    rolls = {}
    for v in index:
        b = v.get("bill")
        if b:
            rolls.setdefault(b["id"], []).append({"id": v["id"], "ch": v["chamber"][0], "dt": v["date"], "q": v.get("question"),
                                                  "k": v["kind"], "res": v.get("result"), "tot": v["totals"],
                                                  "bp": v.get("by_party")})
    allb = {}
    for f in sorted((root / "bills").glob("*.json")):
        b = read_json(f) or {}
        if not b.get("id"):
            continue
        o = bills.override(b["id"])
        rep = b.get("text_replaced") or o.get("replaced")
        act = b.get("latest_action") or {}
        allb[b["id"]] = {
            "b": b.get("label"), "t": bills.current_title(b), "w": bills.short_summary(b),
            "was": bills.introduced_title(b), "pts": bills.points(b),
            "rep": {k: rep.get(k) for k in ("label", "date", "chamber")} if rep else None,
            "law": bool(b.get("became_law")), "act": {"dt": act.get("actionDate"), "t": act.get("text")},
            "intro": b.get("introduced"), "sp": (b.get("sponsor") or {}).get("name"),
            "src": o.get("source") or b.get("summary_source"), "url": b.get("congress_url"),
            "outdated": bool(b.get("summary_outdated") and not o.get("summary")),
            "rolls": sorted(rolls.get(b["id"], []), key=lambda r: (r["dt"], r["id"])),
        }
    _write(out_path(cfg, "app", "bills.json"), allb)
    log.info("App data: %d members, %d bill votes this week, %d coming up, %d bills", len(out), len(week), len(coming), len(allb))
    return True


# ---------------------------------------------------------------- map and ZIP lookup

W, H, SCALE = 960, 600, 2   # the drawing is 960 x 600; the lookup grid is twice as fine


def _albers(lat0, lon0, p1, p2):
    r = math.radians
    n = (math.sin(r(p1)) + math.sin(r(p2))) / 2
    C = math.cos(r(p1)) ** 2 + 2 * n * math.sin(r(p1))
    rho0 = math.sqrt(C - 2 * n * math.sin(r(lat0))) / n

    def f(lon, lat):
        rho = math.sqrt(max(C - 2 * n * math.sin(r(lat)), 0)) / n
        th = n * r(lon - lon0)
        return rho * math.sin(th), rho0 - rho * math.cos(th)
    return f


def _polys(geom):
    return geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]


def _simplify(pts, tol):
    if len(pts) < 4:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        L = math.hypot(dx, dy) or 1e-9
        best, bi = -1, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            d = abs(dy * px - dx * py + bx * ay - by * ax) / L
            if d > best:
                best, bi = d, i
        if best > tol:
            keep[bi] = True
            stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]


def build_geo(cfg):
    from PIL import Image, ImageDraw
    import zipcodes

    root = Path(cfg["output_dir"])
    gj = read_json(root / "districts" / "lookup.geojson")
    if not gj:
        log.warning("App map: no districts/lookup.geojson yet")
        return False
    feats = [(f["properties"]["code"], f["geometry"]) for f in gj["features"]]
    L48 = _albers(37.5, -96, 29.5, 45.5)
    AK = _albers(50, -154, 55, 65)
    HI = _albers(3, -157, 8, 18)

    def raw(lon, lat, st):
        if st == "AK":
            return AK(lon - 360 if lon > 0 else lon, lat)
        return (HI if st == "HI" else L48)(lon, lat)

    def box(states):
        xs, ys = [], []
        for code, g in feats:
            if code[:2] in states:
                for p in _polys(g):
                    for lon, lat in p[0][::3]:
                        x, y = raw(lon, lat, code[:2])
                        xs.append(x)
                        ys.append(y)
        return min(xs), max(xs), min(ys), max(ys)

    lower = {c[:2] for c, _ in feats} - {"AK", "HI"}
    x0, x1, y0, y1 = box(lower)
    s = min((W - 40) / (x1 - x0), (H - 40) / (y1 - y0))
    ab, hb = box({"AK"}), box({"HI"})
    aks, his = 160 / (ab[1] - ab[0]), 100 / (hb[1] - hb[0])

    def proj(lon, lat, st):
        x, y = raw(lon, lat, st)
        if st == "AK":
            return 30 + (x - ab[0]) * aks, H - 25 - (y - ab[2]) * aks
        if st == "HI":
            return 215 + (x - hb[0]) * his, H - 25 - (y - hb[2]) * his
        return 20 + (x - x0) * s, H - 20 - (y - y0) * s

    codes = sorted(c for c, _ in feats)
    idx = {c: i + 1 for i, c in enumerate(codes)}
    rings, paths, area = {}, {}, {}
    for code, g in feats:
        rs, ds, a = [], [], 0
        for p in _polys(g):
            for ri, ring in enumerate(p):
                pts = [proj(lon, lat, code[:2]) for lon, lat in ring]
                q = pts[:-1] if pts[0] == pts[-1] else pts
                if len(q) < 3:
                    continue
                rs.append((ri == 0, q))
                if ri == 0:
                    a += abs(sum(q[i][0] * q[i - 1][1] - q[i - 1][0] * q[i][1] for i in range(len(q)))) / 2
                far = max(range(len(q)), key=lambda i: (q[i][0] - q[0][0]) ** 2 + (q[i][1] - q[0][1]) ** 2)
                sp = _simplify(q[:far + 1], 0.25)[:-1] + _simplify(q[far:] + [q[0]], 0.25)[:-1]
                if len(sp) >= 3:
                    ds.append("M" + "L".join(f"{x:.1f} {y:.1f}" for x, y in sp) + "Z")
        rings[code], paths[code], area[code] = rs, "".join(ds), a

    # Lookup grid: each pixel holds its district's number. Small districts are drawn last so enclaves win.
    img = Image.new("I", (W * SCALE, H * SCALE), 0)
    draw = ImageDraw.Draw(img)
    for code in sorted(codes, key=lambda c: area[c], reverse=True):
        for outer, q in rings[code]:
            if outer:
                draw.polygon([(x * SCALE, y * SCALE) for x, y in q], fill=idx[code])
    px = img.load()
    rows = []
    for y in range(H * SCALE):
        r, cur, n = [], px[0, y], 0
        for x in range(W * SCALE):
            v = px[x, y]
            if v == cur:
                n += 1
            else:
                r += [cur, n]
                cur, n = v, 1
        rows.append(r + [cur, n])

    def at(x, y):
        xi, yi = int(x * SCALE), int(y * SCALE)
        return px[xi, yi] if 0 <= xi < W * SCALE and 0 <= yi < H * SCALE else 0

    # ZIP codes: each ZIP's center point, matched to the district under it (same state only).
    zips = {}
    for z in zipcodes.list_all():
        if not z.get("active") or not z.get("lat"):
            continue
        st = z["state"]
        x, y = proj(float(z["long"]), float(z["lat"]), st)
        v = at(x, y)
        if not (v and codes[v - 1][:2] == st):
            v = 0
            for rad in (1, 2, 3, 4, 6):
                hit = [at(x + dx / SCALE, y + dy / SCALE) for dx in range(-rad, rad + 1) for dy in range(-rad, rad + 1)]
                hit = [h for h in hit if h and codes[h - 1][:2] == st]
                if hit:
                    v = max(set(hit), key=hit.count)
                    break
        if v:
            zips[z["zip_code"]] = v

    svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 600">'
           '<g fill="#3d4146" stroke="#2a2c2f" stroke-width="0.6" stroke-linejoin="round">']
    svg += [f'<path d="{paths[c]}"/>' for c in codes]
    svg.append("</g></svg>")
    p = out_path(cfg, "app", "districts.svg")
    p.write_text("".join(svg), encoding="utf-8")
    _write(out_path(cfg, "app", "geo.json"), {"w": W * SCALE, "h": H * SCALE, "codes": codes, "rows": rows,
                                              "paths": [paths[c] for c in codes], "zips": zips})
    log.info("App map: %d districts, %d ZIP codes", len(codes), len(zips))
    return True
