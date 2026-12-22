"""
Paytm Money daily access token generator (one-command semi-auto helper).

Flow:
  1. Reads PAYTM_API_KEY and PAYTM_API_SECRET from .env
  2. Opens Paytm Money login in your default browser (unless --no-browser)
  3. You complete login + 2FA/passcode and paste the redirected URL (or raw requestToken)
  4. Exchanges it at POST https://developer.paytmmoney.com/accounts/v2/gettoken
  5. Verifies the token against /data/v1/price/live and updates PAYTM_ACCESS_TOKEN in .env

Note: Paytm Money access tokens expire daily at midnight (12:00 AM IST).
"""
from __future__ import annotations

import argparse
import os
import sys
import urllib.parse as urlparse
import webbrowser
from pathlib import Path

import requests
from dotenv import load_dotenv, set_key

ENV_FILE = Path(__file__).resolve().parent / ".env"
LOGIN_URL_TEMPLATE = "https://login.paytmmoney.com/merchant-login?apiKey={api_key}&state={state}"
TOKEN_URL = "https://developer.paytmmoney.com/accounts/v2/gettoken"
PROBE_URL = "https://developer.paytmmoney.com/data/v1/price/live"


def extract_request_token(raw: str) -> str:
    """Accept either a full redirect URL or a bare requestToken string."""
    value = str(raw or "").strip().strip("'\"")
    if not value:
        return ""
    if "://" in value or "?" in value:
        params = urlparse.parse_qs(urlparse.urlparse(value).query)
        for key in ("requestToken", "request_token", "reqToken"):
            hits = params.get(key)
            if hits and hits[0].strip():
                return hits[0].strip()
        return ""
    return value


def exchange_request_token(api_key: str, api_secret: str, request_token: str) -> dict:
    """Exchange a single-use Paytm Money request_token for daily access tokens."""
    response = requests.post(
        TOKEN_URL,
        json={
            "api_key": api_key,
            "api_secret_key": api_secret,
            "request_token": request_token,
        },
        headers={"Content-Type": "application/json", "Accept": "application/json"},
        timeout=20,
    )
    try:
        payload = response.json()
    except ValueError:
        payload = {"raw": (response.text or "")[:300]}
    if response.status_code >= 400:
        raise RuntimeError(f"Token exchange failed (HTTP {response.status_code}): {payload}")
    if not isinstance(payload, dict) or not payload.get("access_token"):
        raise RuntimeError(f"Paytm Money returned no access_token: {payload}")
    return payload


def verify_access_token(access_token: str) -> tuple[bool, str]:
    """Validate the new token against a lightweight NIFTY index LTP probe."""
    try:
        response = requests.get(
            PROBE_URL,
            params={"mode": "LTP", "pref": "NSE:13:INDEX"},
            headers={"x-jwt-token": access_token, "Accept": "application/json"},
            timeout=15,
        )
        if response.status_code == 200:
            return True, "OK"
        return False, f"HTTP {response.status_code}: {(response.text or '')[:200]}"
    except requests.RequestException as exc:
        return False, str(exc)


def load_config() -> tuple[str, str]:
    if not ENV_FILE.exists():
        print(f".env not found at {ENV_FILE}", file=sys.stderr)
        sys.exit(1)
    load_dotenv(ENV_FILE, override=True)
    api_key = (os.getenv("PAYTM_API_KEY") or "").strip()
    api_secret = (os.getenv("PAYTM_API_SECRET") or "").strip()
    missing = []
    if not api_key:
        missing.append("PAYTM_API_KEY")
    if not api_secret:
        missing.append("PAYTM_API_SECRET")
    if missing:
        print(
            f"Missing in .env: {', '.join(missing)}\n"
            "Add them from https://developer.paytmmoney.com/ and re-run.",
            file=sys.stderr,
        )
        sys.exit(1)
    return api_key, api_secret


def main() -> None:
    parser = argparse.ArgumentParser(description="Paytm Money daily access token helper")
    parser.add_argument(
        "--request-token",
        help="Full redirect URL or bare requestToken from Paytm Money login",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Print the login URL without opening a browser automatically",
    )
    parser.add_argument(
        "--skip-verify",
        action="store_true",
        help="Save PAYTM_ACCESS_TOKEN without probing /data/v1/price/live",
    )
    parser.add_argument("--state", default="mterminals", help="Optional OAuth state string")
    args = parser.parse_args()

    api_key, api_secret = load_config()

    raw_token = args.request_token or ""
    if not raw_token:
        login_url = LOGIN_URL_TEMPLATE.format(
            api_key=urlparse.quote(api_key, safe=""),
            state=urlparse.quote(args.state, safe=""),
        )
        print("=" * 64)
        print("Open this Paytm Money login URL and complete 2FA/passcode:")
        print(login_url)
        print("=" * 64)
        if not args.no_browser:
            webbrowser.open(login_url)
        try:
            raw_token = input("Paste the full redirected URL (or requestToken): ")
        except EOFError:
            sys.exit(1)

    request_token = extract_request_token(raw_token)
    if not request_token:
        print("Could not extract requestToken from the value provided.", file=sys.stderr)
        sys.exit(1)

    result = exchange_request_token(api_key, api_secret, request_token)
    access_token = str(result.get("access_token") or "").strip()

    if not args.skip_verify:
        ok, detail = verify_access_token(access_token)
        if not ok:
            print(f"Warning: token probe returned {detail}", file=sys.stderr)
            print("Token was not saved. Recheck the login or use --skip-verify to save it anyway.", file=sys.stderr)
            sys.exit(2)
        else:
            print("Token verified against Paytm Money live data endpoint.")

    set_key(str(ENV_FILE), "PAYTM_ACCESS_TOKEN", access_token)
    print("=" * 64)
    print(f"SUCCESS — PAYTM_ACCESS_TOKEN updated in {ENV_FILE}")
    print("Restart the backend (or switch data source) to use the fresh token.")
    print("=" * 64)


if __name__ == "__main__":
    main()
