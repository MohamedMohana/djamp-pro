"""Who may send requests to the controller.

The controller runs commands and installs software. It listens on 127.0.0.1, so other
computers cannot reach it. The browsers on this computer can, and they send requests there
for any website that asks them to. So the controller answers the desktop app and other
programs on this computer, but no website.
"""

from __future__ import annotations

import re
from typing import Collection, Optional

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

_LOCAL_HOST = re.compile(r"(127\.0\.0\.1|localhost|\[::1\])(:\d+)?", re.IGNORECASE)


class LocalRequestsOnly:
    """Refuses requests from websites before any route sees them."""

    def __init__(self, app: ASGIApp, allow_origins: Collection[str] = ()) -> None:
        self.app = app
        self.allow_origins = allow_origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        refusal = None if scope["type"] == "lifespan" else self._refusal(Headers(scope=scope))
        if refusal is None:
            await self.app(scope, receive, send)
        else:
            await JSONResponse({"detail": refusal}, status_code=403)(scope, receive, send)

    def _refusal(self, headers: Headers) -> Optional[str]:
        # A website can point its own name at 127.0.0.1. To the browser the controller is
        # then a part of that website, but the browser still sends the name it looked up.
        host = headers.get("host", "")
        if not _LOCAL_HOST.fullmatch(host):
            return "DJAMP PRO only answers at 127.0.0.1 and localhost"

        # Browsers say which page sent a request. For a link or a picture they only say
        # whether it was a page of another website. Other programs say nothing.
        origin = headers.get("origin")
        if origin is not None:
            allowed = origin == f"http://{host}" or origin in self.allow_origins
        else:
            allowed = headers.get("sec-fetch-site", "none") in ("none", "same-origin")
        return None if allowed else "DJAMP PRO does not take requests from websites"
