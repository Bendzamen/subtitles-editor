"""Limits how many jobs one network address can start.

Sessions are free to create, so the limit per session alone would not stop a script.
"""

from __future__ import annotations

import ipaddress
import math
import time
from collections import deque

from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from .config import get_settings

WINDOW = 60.0
LIMITED = {"/api/transcriptions", "/api/translations"}


def client_address(scope, header: str) -> str:
    """The visitor's address. The header is set by the proxy in front; without it, the connection's own address counts."""
    peer = (scope.get("client") or ("unknown",))[0]
    for value in (Headers(scope=scope).get(header, "").strip(), peer):
        try:
            address = ipaddress.ip_address(value)
        except ValueError:
            continue
        if address.version == 6:
            if address.ipv4_mapped:
                return str(address.ipv4_mapped)
            # One home or server usually owns a whole /64, so it counts as one visitor.
            return str(ipaddress.ip_network((address, 64), strict=False))
        return str(address)
    return peer


class RateLimit:
    """ASGI middleware, so that a refused upload is turned away before it is read."""

    def __init__(self, app):
        self.app = app
        self.starts: dict[tuple[str, str], deque[float]] = {}

    def wait_for(self, key: tuple[str, str], limit: int, now: float) -> float:
        """Seconds until this start is allowed. 0 means it is, and counts it."""
        if len(self.starts) > 10_000:
            self.starts = {k: v for k, v in self.starts.items() if v[-1] > now - WINDOW}
        recent = self.starts.setdefault(key, deque())
        while recent and recent[0] <= now - WINDOW:
            recent.popleft()
        if len(recent) >= limit:
            return recent[0] + WINDOW - now
        recent.append(now)
        return 0

    async def __call__(self, scope, receive, send):
        settings = get_settings()
        limit = settings.jobs_per_minute
        if scope["type"] == "http" and scope["method"] == "POST" and scope["path"] in LIMITED and limit:
            key = (client_address(scope, settings.client_ip_header), scope["path"])
            if wait := self.wait_for(key, limit, time.monotonic()):
                seconds = math.ceil(wait)
                detail = f"Too many jobs were started from your network. Try again in {seconds} seconds."
                response = JSONResponse({"detail": detail}, status_code=429, headers={"Retry-After": str(seconds)})
                return await response(scope, receive, send)
        await self.app(scope, receive, send)
