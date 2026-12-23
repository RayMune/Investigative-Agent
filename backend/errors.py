from __future__ import annotations

from flask import Flask, jsonify


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400, headers: dict[str, str] | None = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.headers = headers or {}


def register_error_handlers(app: Flask) -> None:
    @app.errorhandler(ApiError)
    def handle_api_error(exc: ApiError):
        response = jsonify({"error": exc.message})
        response.status_code = exc.status
        for key, value in exc.headers.items():
            response.headers[key] = value
        return response

    @app.errorhandler(404)
    def handle_not_found(_):
        return jsonify({"error": "Not found"}), 404

    @app.errorhandler(405)
    def handle_method_not_allowed(_):
        return jsonify({"error": "Method not allowed"}), 405

    @app.errorhandler(413)
    def handle_payload_too_large(_):
        return jsonify({"error": "Request too large"}), 413

    @app.errorhandler(500)
    def handle_internal_error(_):
        return jsonify({"error": "Internal server error"}), 500
