from __future__ import annotations

import unittest
from unittest.mock import MagicMock, patch

from backend.config import Config
from backend.errors import ApiError
from backend.llm import call_google, call_openai_compatible, dispatch_llm, list_provider_models


class TestLLMRelay(unittest.TestCase):
    def setUp(self):
        self.config = Config.from_env()

    def test_unknown_provider_raises(self):
        with self.assertRaises(ApiError):
            dispatch_llm("unknown", "m", "k", "", [{"role": "user", "content": "hi"}], 100, False, None, self.config)

    def test_openai_compatible_retries_without_response_format(self):
        bad_resp = MagicMock(status_code=400, text="unsupported response_format")
        bad_resp.json.return_value = {"error": {"message": "unsupported"}}
        ok_resp = MagicMock(status_code=200)
        ok_resp.json.return_value = {
            "model": "qwen2.5:7b",
            "choices": [{"message": {"content": "Verified answer"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 6},
        }
        with patch("backend.llm.requests.post", side_effect=[bad_resp, ok_resp]) as mock_post:
            result = call_openai_compatible(
                "http://localhost:11434/v1",
                "",
                "qwen2.5:7b",
                "system",
                [{"role": "user", "content": "question"}],
                256,
                True,
                "Local server",
                self.config,
            )
        self.assertEqual(mock_post.call_count, 2)
        self.assertEqual(result["text"], "Verified answer")
        self.assertEqual(result["usage"], {"in": 12, "out": 6})

    def test_google_filters_thought_parts(self):
        resp = MagicMock(status_code=200)
        resp.json.return_value = {
            "candidates": [
                {
                    "finishReason": "STOP",
                    "content": {
                        "parts": [
                            {"text": "hidden", "thought": True},
                            {"text": "Final answer"},
                        ]
                    },
                }
            ],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 4},
        }
        with patch("backend.llm.requests.post", return_value=resp):
            result = call_google(
                "test-key",
                "models/gemini-2.5-flash",
                "system",
                [{"role": "user", "content": "hello"}],
                200,
                False,
                self.config,
            )
        self.assertEqual(result["model"], "gemini-2.5-flash")
        self.assertEqual(result["text"], "Final answer")

    def test_list_local_models(self):
        resp = MagicMock(status_code=200)
        resp.json.return_value = {"data": [{"id": "llama3.2:latest"}, {"id": "qwen2.5:7b"}]}
        with patch("backend.llm.requests.get", return_value=resp):
            models = list_provider_models("local", "", "http://localhost:11434/v1")
        self.assertEqual(models, ["llama3.2:latest", "qwen2.5:7b"])


if __name__ == "__main__":
    unittest.main()
