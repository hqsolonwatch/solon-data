"""Daily digest email: one email per person, only when a bill they follow moved since the last run.

    python -m pipeline.digest

Runs in GitHub Actions right after the daily data update. Needs these repository secrets:
    SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   reads who follows what (never put the service key in the app)
    RESEND_API_KEY                            sends the email
    DIGEST_FROM                               e.g. "Solon Watch <digest@solonwatch.com>" (a domain verified in Resend)
    SITE_URL                                  the app's address, e.g. https://hqsolonwatch.github.io/solon-data/app/
Optional: DIGEST_DAILY_CAP (default 95, under Resend's free limit of 100 a day).

If a secret is missing it does nothing and exits without an error, so the data update is never blocked.
The state file (data/state/digest.json) holds only bill IDs and what was last seen for each; no personal data.
"""
import html
import json
import logging
import os
import sys
import time
from datetime import date

import requests

from .core import load_config, out_path, read_json, write_json

log = logging.getLogger("solon")


MONTHS = ["Jan.", "Feb.", "March", "April", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."]


def day(iso):
    try:
        y, m, d = (int(x) for x in iso.split("-"))
        return f"{MONTHS[m - 1]} {d}"
    except (ValueError, AttributeError):
        return iso or ""


def signature(b, coming):
    act = b.get("act") or {}
    last = (b.get("rolls") or [{}])[-1]
    return "|".join([act.get("dt") or "", act.get("t") or "", last.get("id") or "", coming.get("status") or ""])


def news(b, coming, old):
    """Plain sentences saying what changed for one bill."""
    parts = old.split("|") if old else ["", "", "", ""]
    act = b.get("act") or {}
    out = []
    if coming.get("status") and coming["status"] != parts[3]:
        where = "the House floor" if coming.get("ch") == "h" else "the Senate floor"
        if coming["status"] == "Coming up":
            out.append(f"Scheduled for a vote on {where}" + (f", week of {day(coming['week'])}" if coming.get("week") else "") + ".")
        elif coming["status"].startswith("Expected"):
            out.append("Expected on the Senate floor.")
        else:
            out.append(f"On {where}: {coming['status']}.")
    rolls = b.get("rolls") or []
    if rolls and rolls[-1]["id"] != parts[2]:
        r = rolls[-1]
        out.append(f"{'Senate' if r['ch'] == 's' else 'House'} vote on {day(r['dt'])}: {r.get('q') or ''}, {r.get('res') or ''}.".replace(" ,", ""))
    if (act.get("t") and act.get("t") != parts[1]) and not out:
        out.append(f"Latest action, {day(act.get('dt'))}: {act['t']}")
    return out


class Supa:
    def __init__(self, url, key):
        self.url = url.rstrip("/")
        # New-style secret keys (sb_secret_...) go in the apikey header only; legacy service_role keys use both.
        self.h = {"apikey": key} if key.startswith("sb_") else {"apikey": key, "Authorization": f"Bearer {key}"}

    def rows(self, table, select):
        out, start = [], 0
        while True:
            r = requests.get(f"{self.url}/rest/v1/{table}", params={"select": select},
                             headers={**self.h, "Range": f"{start}-{start + 999}"}, timeout=60)
            r.raise_for_status()
            page = r.json()
            out += page
            if len(page) < 1000:
                return out
            start += 1000

    def emails(self):
        out, page = {}, 1
        while True:
            r = requests.get(f"{self.url}/auth/v1/admin/users", params={"page": page, "per_page": 1000}, headers=self.h, timeout=60)
            r.raise_for_status()
            users = r.json().get("users", [])
            for u in users:
                if u.get("email") and u.get("email_confirmed_at"):
                    out[u["id"]] = u["email"]
            if len(users) < 1000:
                return out
            page += 1


def render(items, site):
    acct = site + "#/account"
    text = ["Bills you follow moved today.", ""]
    rows = []
    for it in items:
        link = f"{site}#/bill/{it['bid']}"
        text += [f"{it['label']}: {it['title']}", *[f"  {n}" for n in it["news"]], f"  {link}", ""]
        rows.append(
            f'<tr><td style="padding:14px 0;border-bottom:1px solid #4b5055">'
            f'<div style="color:#e8b923;font-weight:700;font-size:14px">{html.escape(it["label"])}</div>'
            f'<div style="font-size:18px;font-weight:700;margin:2px 0 4px"><a href="{html.escape(link)}" style="color:#f3f2ec">{html.escape(it["title"])}</a></div>'
            + (f'<div style="color:#d9d9d2;font-size:15px;margin-bottom:6px">{html.escape(it["what"])}</div>' if it.get("what") else "")
            + "".join(f'<div style="font-size:15px;color:#8fdcb4">{html.escape(n)}</div>' for n in it["news"])
            + "</td></tr>")
    text += [f"Change or stop the digest: {acct}"]
    body = (f'<div style="background:#2a2c2f;color:#d9d9d2;font-family:Verdana,sans-serif;padding:24px">'
            f'<div style="max-width:600px;margin:0 auto">'
            f'<div style="display:inline-block;background:#0d5e40;color:#fff;border:2px solid #eef0ea;border-radius:8px;padding:8px 14px;font-weight:800;font-size:20px">Your Solon Watch digest</div>'
            f'<table role="presentation" width="100%" style="border-collapse:collapse;margin-top:16px">{"".join(rows)}</table>'
            f'<p style="font-size:13px;color:#a7abae;margin-top:18px">You get this because you follow these bills on Solon Watch. '
            f'<a href="{html.escape(acct)}" style="color:#8fdcb4">Change or stop the digest</a>.</p></div></div>')
    return "\n".join(text), body


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    need = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY", "DIGEST_FROM", "SITE_URL"]
    missing = [k for k in need if not os.environ.get(k)]
    if missing:
        log.info("Digest skipped: missing %s", ", ".join(missing))
        return 0
    cfg = load_config()
    site = os.environ["SITE_URL"].rstrip("#").rstrip("/") + "/"
    cap = int(os.environ.get("DIGEST_DAILY_CAP") or 95)
    bills = read_json(out_path(cfg, "app", "bills.json")) or {}
    core = read_json(out_path(cfg, "app", "core.json")) or {}
    coming = {c["bid"]: c for c in core.get("upcoming", [])}
    state_path = out_path(cfg, "state", "digest.json")
    state = read_json(state_path) or {}
    old = state.get("sig", {})

    sb = Supa(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    try:   # a small read every day keeps a free Supabase project from pausing for inactivity
        requests.get(f"{sb.url}/rest/v1/profiles", params={"select": "id", "limit": 1}, headers=sb.h, timeout=30).raise_for_status()
    except Exception as e:
        log.warning("Digest: Supabase check failed: %s", e)

    sig = {bid: signature(b, coming.get(bid, {})) for bid, b in bills.items()}
    for bid, c in coming.items():
        sig.setdefault(bid, signature({}, c))
    if not old:
        write_json(state_path, {"sig": sig, "last_run": date.today().isoformat(), "note": "First run: starting point saved, nothing sent."})
        log.info("Digest: first run, saved a starting point for %d bills", len(sig))
        return 0

    congress = cfg["congress"]
    changed = {}
    for bid, s in sig.items():
        if bid in old and old[bid] != s:
            cong = int(bid.rsplit("-", 1)[1]) if "-" in bid else congress
            b = bills.get(bid, {})
            if cong < congress and not b.get("law"):
                continue
            n = news(b, coming.get(bid, {}), old[bid])
            if n:
                changed[bid] = n
    log.info("Digest: %d bills moved", len(changed))

    sent = 0
    if changed:
        follows = sb.rows("follows", "user_id,bill_id")
        off = {p["id"] for p in sb.rows("profiles", "id,digest") if p.get("digest") is False}
        mine = {}
        for f in follows:
            if f["bill_id"] in changed and f["user_id"] not in off:
                mine.setdefault(f["user_id"], []).append(f["bill_id"])
        emails = sb.emails() if mine else {}
        for uid, bids in sorted(mine.items()):
            if uid not in emails:
                continue
            if sent >= cap:
                log.warning("Digest: daily cap of %d reached; %d people not emailed today", cap, len(mine) - sent)
                break
            items = []
            for bid in sorted(bids):
                b, c = bills.get(bid, {}), coming.get(bid, {})
                items.append({"bid": bid, "label": b.get("b") or c.get("b") or bid,
                              "title": b.get("t") or c.get("t") or "", "what": b.get("w") or c.get("w") or "", "news": changed[bid]})
            text, body = render(items, site)
            subject = f"{items[0]['label']} moved today" if len(items) == 1 else f"{len(items)} bills you follow moved today"
            r = requests.post("https://api.resend.com/emails", timeout=60,
                              headers={"Authorization": f"Bearer {os.environ['RESEND_API_KEY']}"},
                              json={"from": os.environ["DIGEST_FROM"], "to": [emails[uid]], "subject": subject,
                                    "text": text, "html": body,
                                    "headers": {"List-Unsubscribe": f"<{site}#/account>"}})
            if r.status_code >= 300:
                log.error("Digest: send failed (%s): %s", r.status_code, r.text[:300])
            else:
                sent += 1
            time.sleep(0.6)   # Resend allows a few requests a second
    write_json(state_path, {"sig": sig, "last_run": date.today().isoformat(), "sent": sent})
    log.info("Digest: %d emails sent", sent)
    return 0


if __name__ == "__main__":
    sys.exit(main())
