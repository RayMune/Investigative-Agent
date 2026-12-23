from __future__ import annotations

import socket
import unittest
from unittest.mock import MagicMock, patch

from backend.config import Config
from backend.errors import ApiError
from backend.security import check_public_url, safe_get, validate_local_endpoint


class TestSecurity(unittest.TestCase):
    def test_rejects_non_http_scheme(self):
        with self.assertRaises(ApiError):
            check_public_url("file:///etc/passwd")

    def test_rejects_loopback_and_private_ips(self):
        for ip in ("127.0.0.1", "10.0.0.5", "192.168.1.10", "169.254.169.254"):
            with patch("backend.security.socket.getaddrinfo", return_value=[(socket.AF_INET, 0, 0, "", (ip, 80))]):
                with self.assertRaises(ApiError):
                    check_public_url("http://internal.test/secret")

    def test_allows_private_when_flag_enabled(self):
        check_public_url("http://127.0.0.1:8080/health", allow_private=True)

    def test_allows_public_ip(self):
        with patch("backend.security.socket.getaddrinfo", return_value=[(socket.AF_INET, 0, 0, "", ("93.184.216.34", 443))]):
            check_public_url("https://example.com/report")

    def test_validate_local_endpoint(self):
        self.assertEqual(validate_local_endpoint("http://localhost:11434/v1"), "http://localhost:11434/v1")
        with self.assertRaises(ApiError):
            validate_local_endpoint("localhost:11434")

    def test_safe_get_blocks_excess_redirects(self):
        config = Config.from_env()
        redirect_resp = MagicMock()
        redirect_resp.is_redirect = True
        redirect_resp.status_code = 302
        redirect_resp.headers = {"Location": "https://example.com/next"}
        with patch("backend.security.check_public_url"), patch("backend.security.requests.get", return_value=redirect_resp):
            with self.assertRaises(ApiError) as ctx:
                safe_get("https://example.com/start", config)
        self.assertIn("Too many redirects", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
