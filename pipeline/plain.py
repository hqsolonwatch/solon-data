"""Simple explanations of bills, in plain language, for the web app.

Each bill gets one or two short sentences that say what it would actually do, written from the
official Congressional Research Service (CRS) summary. The full CRS summary stays one tap away.

Where the explanations come from, in order:
  1. A hand-written summary in overrides/summaries.yaml (always wins).
  2. overrides/plain_seed.json: explanations written for the bills on the site at launch.
  3. Claude, Anthropic's AI model, when the ANTHROPIC_API_KEY secret is set. Only bills whose CRS
     summary is new or has changed are sent, so a normal day costs a fraction of a cent.
Without a key, bills with no explanation yet show the CRS summary's first sentence.

Saved in data/plain.json: {bill id: {"s": explanation, "h": fingerprint of the CRS text, "by": source}}.
"""
import hashlib
import json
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

RULES = """You write one- or two-sentence explanations of U.S. bills for a nonpartisan civic website.
Readers are busy adults with no legal background. Write at about an eighth-grade reading level.

Rules:
- Say what the bill would actually do, concretely: who it affects and what changes. Use everyday words.
- 40 words at most. Plain sentences. No jargon, no acronyms unless widely known (like EPA or NASA).
- Don't start with "This bill" or repeat the bill's name.
- Use only facts in the summary you're given. Don't guess at effects, costs or motives.
- Strictly neutral: no opinions, no praise or criticism, no loaded words, nothing about who supports or opposes it.
- If the bill does many things, name the two or three biggest.
Reply with the explanation only."""


def fingerprint(text):
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16]


def source_text(b):
    """The CRS summary that describes the bill's current text, or None if there isn't one."""
    if b.get("summary_outdated"):
        return None
    t = bills.BOILERPLATE.sub("", (b.get("summary") or "").strip())
    return t[:6000] if len(t) > 40 else None


def ask_claude(key, title, text):
    r = requests.post("https://api.anthropic.com/v1/messages", timeout=60, headers={
        "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        json={"model": MODEL, "max_tokens": 200, "system": RULES,
              "messages": [{"role": "user", "content": f"Bill name: {title}\n\nOfficial summary:\n{text}"}]})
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
    made = seeded = 0
    failures = 0
    for f in sorted(root.glob("bills/*.json")):
        b = read_json(f) or {}
        bid = b.get("id")
        if not bid or bills.override(bid).get("summary"):
            continue
        text = source_text(b)
        if not text:
            continue
        h = fingerprint(text)
        have = cache.get(bid)
        if have and have.get("h") == h:
            continue
        if bid in seed and not have:
            cache[bid] = {"s": seed[bid], "h": h, "by": "seed"}
            seeded += 1
            continue
        if not key or made >= MAX_PER_RUN or failures >= 5:
            continue
        try:
            cache[bid] = {"s": ask_claude(key, bills.current_title(b) or b.get("label"), text), "h": h, "by": MODEL,
                          "dt": time.strftime("%Y-%m-%d")}
            made += 1
            time.sleep(0.3)
        except Exception as e:
            failures += 1
            log.warning("Plain summary for %s failed: %s", bid, e)
    write_json(cache_path, dict(sorted(cache.items())))
    log.info("Plain summaries: %d written by Claude, %d from the launch set, %d total%s", made, seeded, len(cache),
             "" if key else " (no ANTHROPIC_API_KEY: new bills show the CRS sentence)")
    return True


def get(cfg, cache, bid, b):
    """The simple explanation to show, or None to fall back to the CRS sentence."""
    if bills.override(bid).get("summary"):
        return None
    c = cache.get(bid)
    text = source_text(b)
    if not c or not text or c.get("h") != fingerprint(text):
        return None
    return c["s"]
