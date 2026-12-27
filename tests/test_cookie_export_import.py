"""Cookie-Editor / EditThisCookie JSON array export import (name/value/domain/expirationDate)."""
import json, os, sys, tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
home = tempfile.TemporaryDirectory()
os.environ.update(MUSE2API_HOME=home.name, MUSE2API_PROFILE_ROOT=home.name,
                  MUSE2API_KEY="test-only")
import app

EXPORT = [
    {"domain": ".instagram.com", "hostOnly": False, "httpOnly": True, "name": "ig_did",
     "path": "/", "sameSite": "no_restriction", "secure": True,
     "expirationDate": 1829146334, "value": "IG"},
    {"domain": ".muse.ai", "hostOnly": False, "httpOnly": True, "name": "datr",
     "path": "/", "sameSite": "lax", "secure": True,
     "expirationDate": 1829396473, "value": "D"},
    {"domain": ".muse.ai", "hostOnly": False, "httpOnly": True, "name": "hatch_sess",
     "path": "/", "sameSite": "lax", "secure": True,
     "expirationDate": 1800940185, "value": "SESS"},
    {"domain": "muse.ai", "hostOnly": True, "httpOnly": True,
     "name": "hatch_native_auth_device", "path": "/", "sameSite": "strict", "secure": True,
     "expirationDate": 1800202348, "value": "DEV"},
    {"domain": ".facebook.com", "hostOnly": False, "httpOnly": True, "name": "datr",
     "path": "/", "sameSite": "no_restriction", "secure": True,
     "expirationDate": 1829396473, "value": "FB"},
]
text = json.dumps(EXPORT, indent=2)

# JSON array -> cookies only from muse.ai (other domains dropped), expires kept
ck = app.parse_cookie_text(text)
assert ck == {"datr": "D", "hatch_sess": "SESS", "hatch_native_auth_device": "DEV"}, ck
label, cookies, expires = app.parse_batch(text)[0]
assert cookies == ck and expires["hatch_sess"] == 1800940185 and "ig_did" not in cookies

# two arrays in one paste -> two accounts
assert len(app.parse_batch(text + "\n" + text)) == 2

# legacy formats still work
legacy = app.parse_batch("acc-01 | hatch_sess=A; hatch_vml=B\nacc-02 | hatch_sess=C")
assert [(l, c) for l, c, _ in legacy] == [
    ("acc-01", {"hatch_sess": "A", "hatch_vml": "B"}), ("acc-02", {"hatch_sess": "C"})]
assert app.parse_cookie_text('{"hatch_sess":"X"}') == {"hatch_sess": "X"}

# add_account: batch path (multi-line paste, label reused for the single account)
r = app.add_account(app.AccountRequest(batch=text, label="muse-1"))
assert r["count"] == 1 and r["essential_missing"] == [] and r["warning"] == "", r
aid = r["added"][0]["id"]
acc = app.store.get_account(aid)
assert acc["label"] == "muse-1" and len(acc["cookies"]) == 3
assert acc["cookies_exp"]["hatch_sess"] == 1800940185

# add_account: cookie_header path (single-line paste)
r2 = app.add_account(app.AccountRequest(cookie_header=json.dumps(EXPORT)))
assert r2["count"] == 1
assert len(app.store.get_account(r2["added"][0]["id"])["cookies"]) == 3

# update_cookies: JSON export replaces cookies and carries expirationDate
out = app.update_cookies(aid, {"cookie_header": text})
assert out["ok"] and out["cookie_count"] == 3
assert app.store.get_account(aid)["cookies_exp"]["hatch_sess"] == 1800940185

print("PASS: Cookie-Editor JSON export import (domain filter, expires, batch, header, update)")
home.cleanup()
