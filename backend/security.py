from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urljoin, urlparse

import requests

from backend.config import Config
from backend.errors import ApiError


REDIRECT_STATUSES = (301, 302, 303, 307, 308)


def check_public_url(url: str, allow_private: bool = False) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ApiError("Only http and https links can be read")
    if allow_private:
        return
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(parsed.hostname, port)
    except socket.gaierror:
        raise ApiError("Could not resolve " + parsed.hostname)
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise ApiError("Refusing to read a private or local address")


def validate_local_endpoint(base_url: str | None) -> str:
    parsed = urlparse(base_url or "")
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ApiError("Enter the endpoint as a full address, for example http://localhost:11434/v1")
    return base_url or ""


def safe_get(url: str, config: Config) -> requests.Response:
    timeout = (config.request_timeout_connect, config.request_timeout_read)
    current = url
    for _ in range(config.max_redirects):
        check_public_url(current, allow_private=config.allow_private_fetch)
        response = requests.get(
            current,
            headers=config.default_headers,
            timeout=timeout,
            stream=True,
            allow_redirects=False,
        )
        if response.is_redirect or response.status_code in REDIRECT_STATUSES:
            location = response.headers.get("Location")
            response.close()
            if not location:
                break
            current = urljoin(current, location)
            continue
        chunks: list[bytes] = []
        total = 0
        for chunk in response.iter_content(65536):
            total += len(chunk)
            if total > config.max_fetch_bytes:
                response.close()
                limit_mb = max(1, config.max_fetch_bytes // (1024 * 1024))
                raise ApiError(f"Page is larger than {limit_mb} MB")
            chunks.append(chunk)
        response._content = b"".join(chunks)
        response.final_url = current
        return response
    raise ApiError("Too many redirects")
