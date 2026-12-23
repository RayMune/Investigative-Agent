from __future__ import annotations

from flask import Blueprint, Response, current_app, send_from_directory

frontend_bp = Blueprint("frontend", __name__)


@frontend_bp.get("/")
def index():
    config = current_app.config["IJA_CONFIG"]
    return send_from_directory(config.static_dir, "index.html")


@frontend_bp.get("/static/<path:filename>")
def static_files(filename: str):
    config = current_app.config["IJA_CONFIG"]
    response = send_from_directory(config.static_dir, filename)
    if filename.startswith("vendor/"):
        response.cache_control.max_age = config.vendor_cache_max_age
    return response


@frontend_bp.get("/favicon.ico")
def favicon():
    return Response(status=204)
