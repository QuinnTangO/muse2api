"""Offline regression for the 叠号-style rolling renewal via POST /api/auth/check.

/api/session only renews hatch_vml (+48h); /api/auth/check is what rolls hatch_sess (+30d)
and hatch_gw (+1y) forward on every keepalive cycle.
"""
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine as engine_mod  # noqa: E402

OLD, NEW = "sess-old", "sess-new"
now = int(time.time())


class _RawHeaders:
    def __init__(self, set_cookies):
        self._set = set_cookies

    def getlist(self, name):
        if name.lower() == "set-cookie":
            return list(self._set)
        return []


class FakeResp:
    """Response whose Set-Cookie headers are read through resp.raw.headers."""

    def __init__(self, status_code=200, body=None, set_cookies=None):
        self.status_code = status_code
        self._body = body
        self.raw = SimpleNamespace(headers=_RawHeaders(set_cookies or []))
        self.cookies = []

    def json(self):
        return self._body


def session_resp():
    return FakeResp(body={"status": "assigned", "vm_id": None, "vm_state": "DISABLED"},
                    set_cookies=[f"hatch_vml=vml-new; Max-Age=172800; Path=/; Domain=.muse.ai"])


def auth_check_resp(rotate=True, status=200):
    sc = []
    if rotate:
        sc += [f"hatch_sess=; Max-Age=0; Path=/; Domain=.muse.ai",
               f"hatch_sess={NEW}; Max-Age=2592000; Path=/; Domain=.muse.ai",
               f"hatch_gw=gw-new; Max-Age=31536000; Path=/; Domain=.muse.ai"]
    return FakeResp(status_code=status, body={"ok": True}, set_cookies=sc)


def fake_get(url, headers=None, **kw):
    return session_resp()


def fake_post(url, headers=None, json=None, **kw):
    if "/api/auth/check" in url:
        return auth_check_resp()
    return FakeResp(status_code=200, body={})


with patch("requests.get", side_effect=fake_get), patch("requests.post", side_effect=fake_post):
    res = engine_mod.MuseEngine.renew_session_http(
        {"hatch_sess": OLD, "datr": "d", "hatch_gw": "gw-old"}, {}, wake_vm=False)

assert res["auth_check_ok"] is True
assert res["auth_check_rotated"] is True
assert res["cookies"]["hatch_sess"] == NEW, res["cookies"]
assert res["cookies"]["hatch_gw"] == "gw-new", res["cookies"]
assert abs(res["cookies_exp"]["hatch_sess"] - (now + 30 * 86400)) < 3600
assert abs(res["cookies_exp"]["hatch_gw"] - (now + 365 * 86400)) < 3600
assert abs(res["cookies_exp"]["hatch_vml"] - (now + 48 * 3600)) < 3600
assert res["cookies"]["datr"] == "d"
print("PASS auth/check renews hatch_sess 30d and hatch_gw 1y alongside hatch_vml 48h")

# A rejected auth/check (e.g. WAF 403) must not fail the keepalive, but is recorded as not ok.
def forbidden_post(url, headers=None, json=None, **kw):
    if "/api/auth/check" in url:
        return FakeResp(status_code=403, body={"error": "Forbidden"})
    return FakeResp(status_code=200, body={})


with patch("requests.get", side_effect=fake_get), patch("requests.post", side_effect=forbidden_post):
    res2 = engine_mod.MuseEngine.renew_session_http(
        {"hatch_sess": NEW, "datr": "d"}, {}, wake_vm=False)

assert res2["auth_check_ok"] is False
assert res2["auth_check_rotated"] is False
assert res2["cookies"]["hatch_sess"] == NEW, res2["cookies"]
assert res2["cookies"].get("hatch_vml") == "vml-new"
print("PASS rejected auth/check does not break keepalive and leaves the session untouched")

# The renewal must carry browser fingerprint headers (bare cookies would get 403).
seen = {}


def spy_post(url, headers=None, json=None, **kw):
    seen.update(headers or {})
    return auth_check_resp()


with patch("requests.get", side_effect=fake_get), patch("requests.post", side_effect=spy_post):
    engine_mod.MuseEngine.renew_session_http({"hatch_sess": OLD}, {}, wake_vm=False)

assert seen.get("Origin") == "https://muse.ai"
assert seen.get("Referer") == "https://muse.ai/"
assert seen.get("sec-ch-ua") and seen.get("sec-fetch-site") == "same-origin"
assert "hatch_sess=sess-old" in (seen.get("Cookie") or "")
print("PASS auth/check carries browser fingerprint headers and the account cookie")
