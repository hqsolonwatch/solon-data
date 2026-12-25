"""Simple explanations of bills, in plain language, for the web app.

Every bill gets one or two short sentences saying what it would actually do. They're written from
the best official source available, in this order:
  1. the Congressional Research Service (CRS) summary,
  2. the bill's own text from Congress.gov, when CRS hasn't summarized it yet,
  3. the bill's official title, when the title itself describes what the bill does.
When CRS publishes a summary later, the explanation is rewritten from it.

Where the explanations come from:
  - a hand-written summary in overrides/summaries.yaml (always wins),
  - overrides/plain_seed.json (explanations written for the bills on the site at launch),
  - Claude, Anthropic's AI model, when the ANTHROPIC_API_KEY secret is set. Only new or changed bills
    are sent, so a normal day costs a fraction of a cent.

Saved in data/plain.json: {bill id: {"s": explanation, "k": crs|text|title, "h": fingerprint of the source}}.
"""
import hashlib
import html as htmlmod
import logging
import os
import re
import time
from pathlib import Path

import requests

from . import bills
from .core import ROOT, out_path, read_json, write_json

log = logging.getLogger("solon")
MODEL = os.environ.get("PLAIN_MODEL", "claude-haiku-5-5")
MAX_PER_RUN = int(os.environ.get("PLAIN_MAX_PER_RUN", "300"))
DESCRIPTIVE = re.compile(r"^(An? (bill|resolution|joint resolution|concurrent resolution|executive resolution) )?"
                         r"(to|providing|proposing|authorizing|amending|requiring|directing|designating|expressing|"
                         r"recognizing|condemning|supporting|establishing|extending|making|disapproving|electing|"
                         r"relating|authorizing)\b", re.I)

RULES = """You write one- or two-sentence explanations of U.S. bills for a nonpartisan civic website.
Readers are busy adults with no legal background. Write at about an eighth-grade reading level.

Rules:
- Say what the bill would actually do, concretely: who it affects and what changes. Use everyday words.
- 35 words at most. Plain sentences. No jargon. No acronyms unless widely known (EPA, NASA, IRS).
- Don't start with "This bill" or repeat the bill's name.
- Use only facts in the source you're given. Don't guess at effects, costs or motives.
- Strictly neutral: no opinions, no praise or criticism, no loaded words, nothing about who supports or opposes it.
- If it does many things, name the two or three biggest.
Reply with the explanation only."""
KIND_NOTE = {"crs": "Official summary", "text": "The bill's text (excerpt)", "title": "The bill's official title"}


def fingerprint(text):
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16]


def crs_text(b):
    """The CRS summary of the bill's current text, or None."""
    if b.get("summary_outdated"):
        return None
    t = bills.BOILERPLATE.sub("", (b.get("summary") or "").strip())
    return t[:6000] if len(t) > 40 else None


def title_text(b):
    t = (b.get("title") or "").strip()
    return t if len(t) > 30 and DESCRIPTIVE.search(t) else None


def bill_text(b):
    """The latest text version from Congress.gov, as plain text (first part only)."""
    key = os.environ.get("API_DATA_GOV_KEY")
    if not key:
        return None
    base = f'https://api.congress.gov/v3/bill/{b["congress"]}/{b["type"]}/{b["number"]}/text'
    r = requests.get(base, params={"format": "json", "api_key": key}, timeout=60)
    if r.status_code != 200:
        return None
    versions = r.json().get("textVersions") or []
    for v in versions:
        fm = next((f for f in v.get("formats") or [] if f.get("type") == "Formatted Text"), None)
        if fm:
            page = requests.get(fm["url"], timeout=60, headers={"User-Agent": "SolonWatch-data-pipeline/1.0"})
            if page.status_code == 200:
                t = re.sub(r"<[^>]+>", " ", page.text)
                t = re.sub(r"\s+", " ", htmlmod.unescape(t)).strip()
                return t[:15000] if len(t) > 200 else None
    return None


def ask_claude(key, title, kind, text):
    r = requests.post("https://api.anthropic.com/v1/messages", timeout=60, headers={
        "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        json={"model": MODEL, "max_tokens": 200, "system": RULES,
              "messages": [{"role": "user", "content": f"Bill name: {title}\n\n{KIND_NOTE[kind]}:\n{text}"}]})
    r.raise_for_status()
    out = "".join(c.get("text", "") for c in r.json().get("content", []) if c.get("type") == "text").strip()
    out = re.sub(r"\s+", " ", out).strip().strip('"')
    if not out or len(out) > 400:
        raise ValueError("unexpected reply")
    return out


def update(cfg):
    root = Path(cfg["output_dir"])
    cache_path = out_path(cfg, "plain.json")
    cache = read_json(cache_path) or {}
    seed = read_json(ROOT / "overrides" / "plain_seed.json") or {}
    key = os.environ.get("ANTHROPIC_API_KEY")
    made = seeded = failures = 0
    for f in sorted(root.glob("bills/*.json")):
        b = read_json(f) or {}
        bid = b.get("id")
        if not bid or bills.override(bid).get("summary"):
            continue
        have = cache.get(bid)
        if have and "k" not in have:
            have["k"] = "crs"                          # entries saved before sources were recorded
        crs = crs_text(b)
        if crs:
            kind, src = "crs", crs
        elif have and have.get("k") in ("text", "title"):
            continue                                   # already explained; waiting for a CRS summary
        else:
            kind, src = ("title", title_text(b))
        h = fingerprint(src) if src else None
        if have and have.get("k") == kind and have.get("h") == h and h:
            continue
        if bid in seed and not have and src:
            cache[bid] = {"s": seed[bid], "k": kind, "h": h, "by": "seed"}
            seeded += 1
            continue
        if not key or made >= MAX_PER_RUN or failures >= 5:
            continue
        try:
            if kind != "crs":
                txt = bill_text(b)
                if txt:
                    kind, src, h = "text", txt, fingerprint(txt)
            if not src:
                continue
            cache[bid] = {"s": ask_claude(key, bills.current_title(b) or b.get("label"), kind, src), "k": kind, "h": h,
                          "by": MODEL, "dt": time.strftime("%Y-%m-%d")}
            made += 1
            time.sleep(0.3)
        except Exception as e:
            failures += 1
            log.warning("Plain summary for %s failed: %s", bid, e)
    write_json(cache_path, dict(sorted(cache.items())))
    log.info("Plain summaries: %d written by Claude, %d from the launch set, %d total%s", made, seeded, len(cache),
             "" if key else " (no ANTHROPIC_API_KEY set)")
    return True


def get(cfg, cache, bid, b):
    """(explanation, source kind) to show, or (None, None) to fall back to the CRS sentence."""
    if bills.override(bid).get("summary"):
        return None, None
    c = cache.get(bid)
    if not c:
        return None, None
    crs = crs_text(b)
    if crs:
        return (c["s"], "crs") if c.get("k") == "crs" and c.get("h") == fingerprint(crs) else (None, None)
    return (c["s"], c.get("k") or "title") if c.get("k") in ("text", "title", None) else (None, None)
