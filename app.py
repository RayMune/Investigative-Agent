from __future__ import annotations

from backend import create_app

app = create_app()


if __name__ == "__main__":
    config = app.config["IJA_CONFIG"]
    print(f"\n  Investigative Journalism Agent running at http://{config.host}:{config.port}\n")
    app.run(host=config.host, port=config.port, debug=config.debug, threaded=True)
