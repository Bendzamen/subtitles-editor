"""Anonymous per-browser sessions.

Each browser gets a random token in an HttpOnly cookie. Jobs belong to the token that created them and
look like "not found" to everybody else. There is no login and nothing to sign up for.
"""

from __future__ import annotations

import hashlib
import re
import secrets

from fastapi import Request, Response

from .config import get_settings

COOKIE = "subtitle_session"
_TOKEN = re.compile(r"^[A-Za-z0-9_-]{43}$")
MAX_AGE = 60 * 60 * 24 * 180


def session_id(request: Request, response: Response) -> str:
    token = request.cookies.get(COOKIE, "")
    if not _TOKEN.match(token):
        token = secrets.token_urlsafe(32)
        response.set_cookie(
            COOKIE,
            token,
            max_age=MAX_AGE,
            httponly=True,
            samesite="lax",
            secure=get_settings().cookie_secure,
            path="/",
        )
    # Only a digest is kept, so logs and memory never contain a usable cookie.
    return hashlib.sha256(token.encode()).hexdigest()[:32]
