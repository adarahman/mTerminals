"""
Shoonya (Finvasia) OAuth daily access token generator.

Flow:
  1. Reads SHOONYA_CLIENT_ID (or SHOONYA_VENDOR_CODE / SHOONYA_USER_ID)
     and SHOONYA_SECRET_CODE (or SHOONYA_API_SECRET) from .env
  2. Opens https://api.shoonya.com/OAuthlogin/authorize/oauth?client_id=<id>
  3. You log in + complete 2FA and paste the redirected URL (or raw ?code=...)
  4. Computes checksum = sha256(client_id + secret_code + auth_code)
  5. Exchanges at POST https://api.shoonya.com/NorenWClientAPI/GenAcsTok
  6. Updates SHOONYA_ACCESS_TOKEN in .env (valid 24 hours; bypasses QuickAuth 502)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.parse as urlparse
import webbrowser
from pathlib import Path

import requests
from dotenv import load_dotenv, set_key

ENV_FILE = Path(__file__).resolve().parent / ".env"
AUTHORIZE_URL = "https://api.shoonya.com/OAuthlogin/authorize/oauth"
TOKEN_URL = "https://api.shoonya.com/NorenWClientAPI/GenAcsTok"


def extract_auth_code(raw: str) -> str:
    """Accept either a full redirect URL containing ?code=... or a bare auth code."""
    value = str(raw or "").strip().strip("'\"")
    if not value:
        return ""
    if "://" in value or "?" in value:
        params = urlparse.parse_qs(urlparse.urlparse(value).query)
        for key in ("code", "auth_code"):
            hits = params.get(key)
            if hits and hits[0].strip():
                return hits[0].strip()
        return ""
    return value


def exchange_auth_code(client_id: str, secret_code: str, auth_code: str) -> dict:
    """Exchange a Shoonya OAuth authorization code for a 24-hour susertoken."""
    checksum = hashlib.sha256(
        f"{client_id}{secret_code}{auth_code}".encode("utf-8")
    ).hexdigest()
    body = f"jData={json.dumps({'code': auth_code, 'checksum': checksum})}"
    response = requests.post(
        TOKEN_URL,
        headers={"Content-Type": "text/plain"},
        data=body,
        timeout=20,
    )
    try:
        payload = response.json()
    except ValueError:
        raise RuntimeError(
            f"Shoonya GenAcsTok returned non-JSON (HTTP {response.status_code}): {(response.text or '')[:300]}"
        )
    if response.status_code >= 400 or payload.get("stat") != "Ok":
        raise RuntimeError(f"Shoonya GenAcsTok rejected: {payload}")
    token = str(payload.get("susertoken") or payload.get("access_token") or "").strip()
    if not token:
        raise RuntimeError(f"Shoonya GenAcsTok returned no token: {payload}")
    return {"access_token": token, "raw": payload}


def load_config() -> tuple[str, str]:
    if not ENV_FILE.exists():
        print(f".env not found at {ENV_FILE}", file=sys.stderr)
        sys.exit(1)
    load_dotenv(ENV_FILE, override=True)
    client_id = (
        os.getenv("SHOONYA_CLIENT_ID")
        or os.getenv("SHOONYA_VENDOR_CODE")
        or os.getenv("SHOONYA_USER_ID")
        or ""
    ).strip()
    secret_code = (
        os.getenv("SHOONYA_SECRET_CODE")
        or os.getenv("SHOONYA_API_SECRET")
        or ""
    ).strip()
    missing = []
    if not client_id:
        missing.append("SHOONYA_CLIENT_ID (or SHOONYA_VENDOR_CODE / SHOONYA_USER_ID)")
    if not secret_code:
        missing.append("SHOONYA_SECRET_CODE (or SHOONYA_API_SECRET)")
    if missing:
        print(f"Missing in .env: {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)
    return client_id, secret_code


def main() -> None:
    parser = argparse.ArgumentParser(description="Shoonya OAuth daily access token helper")
    parser.add_argument("--code", help="Full redirect URL or bare authorization code")
    parser.add_argument("--no-browser", action="store_true", help="Do not open browser automatically")
    args = parser.parse_args()

    client_id, secret_code = load_config()

    raw = args.code or ""
    if not raw:
        login_url = f"{AUTHORIZE_URL}?client_id={urlparse.quote(client_id, safe='')}"
        print("=" * 64)
        print("Open this Shoonya OAuth login URL and complete 2FA:")
        print(login_url)
        print("=" * 64)
        if not args.no_browser:
            webbrowser.open(login_url)
        try:
            raw = input("Paste the full redirected URL (or ?code=...): ")
        except EOFError:
            sys.exit(1)

    auth_code = extract_auth_code(raw)
    if not auth_code:
        print("Could not extract authorization code from the value provided.", file=sys.stderr)
        sys.exit(1)

    result = exchange_auth_code(client_id, secret_code, auth_code)
    set_key(str(ENV_FILE), "SHOONYA_ACCESS_TOKEN", result["access_token"])
    print("=" * 64)
    print(f"SUCCESS — SHOONYA_ACCESS_TOKEN updated in {ENV_FILE}")
    print("Restart the backend — Shoonya will now use OAuth/NorenWClientAPI.")
    print("=" * 64)


if __name__ == "__main__":
    main()
