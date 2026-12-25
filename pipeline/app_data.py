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

from . import bills, plain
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
        if core in ACRONYMS or not re.search(r"[AEIOUY]", core) or re.fullmatch(r"(?:[A-Z]\.){2,}[A-Z]?", w.upper().strip(",")):
            words.append(w.upper())
        elif i and w.lower() in LOW:
            words.append(w.lower())
        else:
            words.append(w[:1].upper() + w[1:].lower())
    return _clip(" ".join(words), 52)


class Bills:
    """Bill names and summaries, read once each."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.dir = Path(cfg["output_dir"]) / "bills"
        self.cache = {}
        self.plain = read_json(Path(cfg["output_dir"]) / "plain.json") or {}

    def what(self, bid, b):
        """(text, source kind): the simple explanation if there is one, else the CRS summary's first sentence."""
        p, kind = plain.get(self.cfg, self.plain, bid, b)
        return (p, kind) if p else (bills.short_summary(b), None)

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
        w, _ = self.what(bid, b)
        return {"t": _clip(bills.current_title(b) or "", 110) if bills.current_title(b) != label else "",
                "w": _clip(w or "", 260),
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

    # Biggest lobbying spenders this year: each lobbying report counted once, even if it names many bills.
    year = today.year if any(True for _ in (root / "lobbying").glob("*.json")) else None
    seen, spend, names, reports = set(), {}, {}, {}
    for f in (root / "lobbying").glob("*.json"):
        L = read_json(f) or {}
        for c in L.get("clients", []):
            names[c["client"]] = re.sub(r"\b(?:[A-Za-z]\.){2,}", lambda m: m.group(0).upper(), c.get("display_name") or c["client"])
        for x in L.get("filings", []):
            if x.get("year") != (year or 0) or not x.get("amount") or x["filing_uuid"] in seen:
                continue
            seen.add(x["filing_uuid"])
            spend[x["client"]] = spend.get(x["client"], 0) + x["amount"]
            reports[x["client"]] = reports.get(x["client"], 0) + 1
    if not spend and year:          # early in a year: use last year
        year -= 1
        for f in (root / "lobbying").glob("*.json"):
            for x in (read_json(f) or {}).get("filings", []):
                if x.get("year") == year and x.get("amount") and x["filing_uuid"] not in seen:
                    seen.add(x["filing_uuid"])
                    spend[x["client"]] = spend.get(x["client"], 0) + x["amount"]
                    reports[x["client"]] = reports.get(x["client"], 0) + 1
    top = sorted(spend.items(), key=lambda t: -t[1])[:3]
    lobby = {"year": year, "reports": len(seen),
             "top": [{"n": names.get(c, c.title()), "amt": round(a), "r": reports[c]} for c, a in top]}

    dist = read_json(root / "districts" / "index.json") or {}
    pp = {d["code"]: d.get("polsby_popper") for d in dist.get("districts", [])}
    _write(out_path(cfg, "app", "core.json"), {
        "asof": today.isoformat(), "congress": cfg["congress"], "cycle": cfg["election_cycle"],
        "members": out, "week": week, "upcoming": coming, "pp": pp, "lobby": lobby})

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
        w, kind = B.what(b["id"], b)
        allb[b["id"]] = {
            "b": b.get("label"), "t": bills.current_title(b), "w": w, "pl": kind,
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


# ---------------------------------------------------------------- street-level map

def _round(coords, nd):
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], nd), round(coords[1], nd)]
    return [_round(c, nd) for c in coords]


def build_map(cfg):
    """data/app/districts/us.geojson: every district, lightly detailed, for the zoomed-out map."""
    root = Path(cfg["output_dir"])
    gj = read_json(root / "districts" / "lookup.geojson")
    if not gj:
        log.warning("App map: no districts/lookup.geojson yet")
        return False
    feats = [{"type": "Feature", "properties": {"code": f["properties"]["code"]},
              "geometry": {"type": f["geometry"]["type"], "coordinates": _round(f["geometry"]["coordinates"], 3)}}
             for f in gj["features"]]
    _write(out_path(cfg, "app", "districts", "us.geojson"), {"type": "FeatureCollection", "features": feats})
    log.info("App map: %d districts in the national file", len(feats))
    return True


def build_detailed(cfg, http, local=None):
    """data/app/districts/{state}.geojson: each state's districts from the Census Bureau's full-detail
    TIGER/Line file, which follows streets and blocks, so the map shows where a line splits a neighborhood."""
    from shapely.geometry import mapping, shape
    from .districts import STATES, fetch_shapefile

    d = cfg["districts"]
    url = d.get("detailed_file", "https://www2.census.gov/geo/tiger/TIGER{year}/CD/tl_{year}_us_cd{congress}.zip")
    url = url.format(year=d["boundary_year"], congress=cfg["congress"])
    rd = fetch_shapefile(http, url, local)
    fp_field = next(f[0] for f in rd.fields[1:] if f[0].startswith("CD") and f[0].endswith("FP"))
    by_state = {}
    for sr in rd.iterShapeRecords():
        rec = sr.record.as_dict()
        st, num = STATES.get(rec["STATEFP"]), rec[fp_field]
        if st is None or num in ("98", "ZZ"):
            continue
        code = f"{st}-AL" if num == "00" else f"{st}-{num}"
        g = shape(sr.shape.__geo_interface__).buffer(0).simplify(0.00003, preserve_topology=True)   # about 3 meters
        gm = mapping(g)
        by_state.setdefault(st, []).append({"type": "Feature", "properties": {"code": code},
                                            "geometry": {"type": gm["type"], "coordinates": _round(gm["coordinates"], 5)}})
    for st, feats in by_state.items():
        _write(out_path(cfg, "app", "districts", f"{st}.geojson"), {"type": "FeatureCollection", "features": feats})
    _write(out_path(cfg, "app", "districts", "index.json"),
           {"source": url.rsplit("/", 1)[-1], "states": sorted(by_state)})
    log.info("App map: detailed districts for %d states from %s", len(by_state), url.rsplit("/", 1)[-1])
    return True
