from __future__ import annotations

from flask import Flask

from backend.routes.frontend import frontend_bp
from backend.routes.llm import llm_bp
from backend.routes.research import research_bp
from backend.routes.subagents import subagents_bp
from backend.routes.system import system_bp


def register_blueprints(app: Flask) -> None:
    app.register_blueprint(frontend_bp)
    app.register_blueprint(system_bp)
    app.register_blueprint(research_bp)
    app.register_blueprint(subagents_bp)
    app.register_blueprint(llm_bp)
