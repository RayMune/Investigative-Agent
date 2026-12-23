# Technical Documentation: Investigative Journalism Agent

This document describes the system architecture, module responsibilities, data flows, configuration knobs, deployment considerations, and known technical limitations of the Investigative Journalism Agent as currently implemented.

---

## 1. Architectural Overview

The system splits work strictly between a zero-build browser client and a lightweight stateless Flask backend:

- **Browser client (`static/`)**: Owns PDF parsing, OCR, chunking, heading/page-number annotation, entity extraction, full-text BM25 indexing, persistent case storage, WebGPU inference, citation verification, briefing exports, and all interactive UI state.
- **Flask backend (`app.py`, `backend/`)**: Handles only operations a browser cannot reliably or safely perform on its own: keyless metasearch, cross-origin page/PDF downloading and text extraction, Wayback Machine lookups, parallel research subagent orchestration, and stateless LLM API proxying.

There is no database server, no frontend build step (bundler/transpiler), and no server-side storage for user documents or API keys.

### High-Level Request Flow

1. **Local document query**:
   `User question` -> `MiniSearch BM25 index (in memory, backed by IndexedDB)` -> `Top 18 to 150 passages` -> `Context budgeter (llm.js)` -> `Single prompt or multi-pass note-taking batches` -> `Active LLM backend (WebGPU worker or /api/llm)` -> `Paragraph parser & grounding verifier (verify.js)` -> `Cited prose + verbatim Key lines`
2. **Open-web query**:
   `User question` -> `POST /api/research` -> `SearchService (ddgs / DDG HTML)` -> `PageReader (ThreadPoolExecutor, trafilatura / pypdf / Wayback)` -> `Save fetched text to IndexedDB` -> `Active LLM backend` -> `Cited prose + verbatim Key lines`
3. **Parallel subagent run**:
   `User question + roles/filters` -> `POST /api/subagents/dispatch (HTTP 202)` -> `SubagentRunner fans out up to 5 workers` -> `Client polls GET /api/subagents/jobs/<id>` -> `Deduplicated unique_sources saved to IndexedDB` -> `Active LLM backend synthesizes cited summary`

---

## 2. Backend Modules (`backend/`)

`app.py` is a thin WSGI entrypoint that exports `app = create_app()`. All logic lives under `backend/`:

| Module | Responsibility |
|---|---|
| `backend/__init__.py` | App factory `create_app()`, `.env` loading via `python-dotenv`, MIME registration (`.js`, `.mjs`, `.wasm`, `.json` to avoid Windows registry issues), logging setup, shared pools/caches/limiters, security headers, and optional CORS. |
| `backend/config.py` | Frozen `Config` dataclass parsed from environment variables with safe defaults and lower-bound validation. |
| `backend/errors.py` | `ApiError(message, status, headers)` exception and JSON handlers for `404`, `405`, `413`, `500`, and `ApiError`. |
| `backend/cache.py` | Thread-safe LRU `TTLCache` (with hit/miss stats, expiry cleanup, and `clear()`) plus a sliding-window per-client `RateLimiter`. |
| `backend/text_utils.py` | `clean()`, `site_of()`, `clamp_int()`, `json_body()`, `sanitize_domains()`, `is_http_url()`, and `client_ip()`. |
| `backend/security.py` | `check_public_url()` (DNS lookup + IP rejection for private, loopback, link-local, reserved, multicast, and unspecified addresses), `validate_local_endpoint()`, and `safe_get()` (manual redirect loop checking every hop and enforcing `IJA_MAX_FETCH_MB`). |
| `backend/search.py` | `SearchService` supporting `web` and `news` search via `ddgs`, fallback to `https://html.duckduckgo.com/html/`, `site:` filter injection, deduplication by URL, region/timelimit parameters, and caching. |
| `backend/extractor.py` | `extract_pdf_text()` via `pypdf`, `extract_html_text()` via `trafilatura` (with BeautifulSoup fallback when extracted text is under 200 chars), `find_wayback_snapshot()`, and pooled `PageReader` (reads up to 10 URLs concurrently, enforces a 150-char readability floor, falls back to Wayback on fetch failure unless blocked for SSRF/invalid URL). |
| `backend/subagents.py` | Role registry (`web_scout`, `news_monitor`, `fact_checker`, `entity_profiler`, `archive_hunter`), `plan_subagent_tasks()`, deterministic `extract_key_excerpts()`, URL deduplication (`_aggregate_sources`), bounded LRU `SubagentRegistry`, and parallel `SubagentRunner` with optional per-subagent server-side synthesis. |
| `backend/llm.py` | Stateless relay and model lister for Anthropic (official SDK, supports server-side fallback beta on specific models), OpenAI, Google Gemini (strips `thought` parts), and local OpenAI-compatible servers (retries without `response_format` if the server returns HTTP 400). |
| `backend/routes/frontend.py` | Serves `/`, `/static/<path>` (sets `Cache-Control: max-age` for `vendor/`), and `/favicon.ico` (`204`). |
| `backend/routes/system.py` | `GET /api/health`, `GET /api/status`, and `POST /api/cache/clear`. |
| `backend/routes/research.py` | `POST /api/search`, `POST /api/read`, and `POST /api/research` with rate-limit enforcement. |
| `backend/routes/subagents.py` | `GET /api/subagents/roles`, `POST /api/subagents/run`, `POST /api/subagents/dispatch`, `GET /api/subagents/jobs`, `GET /api/subagents/jobs/<job_id>`. |
| `backend/routes/llm.py` | `POST /api/llm` and `POST /api/models` with strict message/role validation and latency logging (never logs API keys or prompts). |

---

## 3. Frontend Modules (`static/`)

All JavaScript files are native ES modules loaded from `static/index.html` with no compilation step. Vendor libraries live under `static/vendor/`.

| Module | Responsibility |
|---|---|
| `static/js/app.js` | Bootstraps app, checks `/api/health`, loads subagent roles and browser model catalog, restores active case index, auto-reloads cached WebGPU models, manages focus-preserving re-renders. |
| `static/js/utils.js` | DOM helpers, HTML escaping, byte/number formatting, URL safety check (`safeUrl`), ID generator, toast notifications, file download, and CSV cell quoting. |
| `static/js/store.js` | Minimal `IndexedDB` wrapper (`ija`, version 1) with two object stores: `chunks` (keyed by `caseId`) and `texts` (keyed by `caseId:sourceId`). |
| `static/js/state.js` | Persistent state in `localStorage` (`ija.v3`), optional session-only API keys in `sessionStorage` (`ija.keys`), runtime connection/progress/UI state, and legacy case migration (`fixCase`). |
| `static/js/docs.js` | PDF text extraction via `pdf.js`, canvas-to-`tesseract.js` OCR for pages under 40 characters, overlapping chunking (`CHUNK = 1100`, 150-char overlap), `MiniSearch` indexing (`t` boost 2, `f` boost 0.5, prefix + fuzzy `0.15`), and query scoring (multi-term bonus + 2x exact-phrase boost, max 2 chunks per page). |
| `static/js/citations.js` | Detects Volume, Appendix, Part, Chapter, Schedule, and Index headings plus printed page numbers near top/bottom page edges (skips dense contents pages) and formats labels like `Chapter 2, p. 12 (doc page 142)`. |
| `static/js/entities.js` | Regex/capitalisation-based extractor for recurring people, organisations, and entities across document chunks and answer paragraphs. |
| `static/js/hf.js` | Queries Hugging Face Hub API for ONNX `text-generation` models, inspects repo blobs, selects preferred quantization (`q4f16` -> `q4` -> `fp16` -> `int8` -> `uint8` -> `quantized` -> `bnb4` -> `fp32`), reads `max_position_embeddings` from `config.json`, and locates `transformers-cache` entries. |
| `static/js/llm.js` | Unified interface over WebLLM worker, Transformers.js worker, local servers, and cloud APIs. Computes prompt character/token budgets, serializes GPU/local calls through a promise queue, supports `AbortSignal`, and repairs malformed/truncated JSON replies (`parseJSON`, `closeJSON`). |
| `static/js/verify.js` | Strips `<think>` blocks and markdown noise, maps `[P#]`/`[S#]` tags to citation indices, flags echoed prompts/empty/uncited outputs, checks quote substrings and >=50% content-word overlap (`supported()`), and extracts verbatim `keyLines()`. |
| `static/js/agent.js` | Orchestrates `docsTurn`, `webTurn`, and `subagentsTurn`, including multi-pass note-taking when passage batches exceed context budget and automatic context shrinking (`fitChat`, 0.6x scale retries on context-length errors). |
| `static/js/subagents.js` | Fetches roles from `/api/subagents/roles` (with built-in fallback), dispatches async jobs, polls status updates with abort handling, and builds human-readable progress text. |
| `static/js/cases.js` | Case create/open/delete, multi-file and recursive drag-and-drop directory ingestion, progress updates, and portable `.case.json` export/import (version 3 format). |
| `static/js/briefing.js` | Generates briefing modal HTML, Markdown export, sources CSV export, entities CSV export, and passage/source text modal content. |
| `static/js/views.js` | Pure HTML template renderers for header, privacy banner, start screen, 4-step workflow, subagent launcher/status grid, threads, and evidence tab. |
| `static/js/events.js` | Delegated event handling for clicks, inputs, changes, keyboard shortcuts (including arrow-key tab navigation), file inputs, drag-and-drop, and `beforeunload` warnings during active work. |
| `static/js/tjs-worker.js` | Off-main-thread Web Worker running `AutoTokenizer` and `AutoModelForCausalLM` via Transformers.js and ONNX Runtime WebGPU with shader warmup and interrupt support. |
| `static/js/webllm-worker.js` | Off-main-thread Web Worker hosting `WebWorkerMLCEngineHandler`. |

CSS is split into `static/css/tokens.css`, `layout.css`, and `components.css`, with `app.css` kept as an `@import` manifest. `static/index.html` links the three stylesheets directly to avoid sequential `@import` waterfalls.

---

## 4. Model Modes and Context Budgeting

`static/js/llm.js` sets prompt budgets and retrieval depth based on the selected mode:

| Mode | Default Passages | "Read more widely" | Char Budget | Max Output | Web Sources |
|---|---|---|---|---|---|
| **Browser (WebGPU)** | 18 | 40 | `max(2000, floor((ctx - out - 450) * 2.6))` | `min(1000, floor(ctx * 0.25))` | 2 to 5 |
| **Local server** | 30 | 80 | 14,000 | 2,048 | 3 |
| **Cloud API** | 60 | 150 | 70,000 | 16,000 | 5 |

**Model-size reality check:** While tiny WebGPU models such as `Qwen2.5 0.5B`, `Qwen3 0.6B`, or `LFM2.5 350M` can load and answer simple prompts to confirm WebGPU works, `static/js/llm.js` explicitly flags models under ~1.5B parameters (`tiny()` and `small()` helpers). In practice, sub-1.5B models often echo instructions, miss facts, or fail to emit valid citation tags on long passages. For actual investigative work, use `Qwen3-4B`, `Phi-4-mini`, a 7B+ local model (e.g., `qwen2.5:7b`), or a cloud model.

---

## 5. Configuration, Deployment, and Operational Hardening

- **Environment config**: All server settings load from environment variables (or `.env` via `python-dotenv`). See `.env.example` and the root `README.md` for the full 34-variable reference covering host/port, fetch caps, cache sizing/TTLs, timeouts, subagent limits, CORS origins, and rate limits.
- **Security headers**: Every HTTP response sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `X-Frame-Options: DENY`.
- **SSRF guard**: Outbound page fetching resolves DNS and rejects private, loopback, link-local, reserved, multicast, and unspecified IPs on every redirect hop unless `IJA_ALLOW_PRIVATE_FETCH=1`.
- **Production servers**: Use `gunicorn -w 4 -b 0.0.0.0:5000 --timeout 600 app:app` on Linux/macOS or `waitress-serve --listen=0.0.0.0:5000 --threads=8 app:app` on Windows. Note that `TTLCache`, `RateLimiter`, and `SubagentRegistry` are in-process memory structures; with multiple Gunicorn workers, async subagent job polling (`/api/subagents/jobs/<id>`) requires sticky routing or running a single multi-threaded worker (e.g., `--workers 1 --threads 8`) if you rely on in-memory job lookup across requests.

---

## 6. Version Control and Testing

- Source, config, vendored assets, and tests are tracked in Git. Note that `static/vendor/transformers/transformers.min.js` contains minified model class names (32 alphanumeric characters, including a Mistral model class name) that can trigger GitHub push protection false positives; handle this via GitHub's false-positive unblock flow or `.github/secret_scanning.yml`.
- Automated backend tests live in `tests/` using Python's standard `unittest` (runnable via `pytest -v` or `python -m unittest discover -s tests -v`), covering caching, rate limiting, text/URL utilities, SSRF/redirect checks, search fallback, HTML/Wayback extraction, subagent planning/execution/routes, LLM relay error mapping, and API routes.
- Code style and linting config is declared in `pyproject.toml` (`ruff`, `line-length = 120`, `target-version = "py310"`).

---

## 7. Known Technical Limitations

1. **Hardware dependence**: In-browser WebGPU inference and OCR speed depend heavily on local GPU VRAM, CPU speed, and available RAM. Very large scanned archives can strain single browser tabs.
2. **Keyword-only document search**: `MiniSearch` BM25 does not capture synonyms or conceptual paraphrases unless terms overlap or fuzzy/prefix rules match.
3. **English-only bundled OCR**: `static/vendor/tesseract/lang/` currently ships only `eng.traineddata.gz`. Non-English scans require adding language traineddata files.
4. **Heuristic entity extraction and heading detection**: Both modules use deterministic regex rules without NER models, so false positives, missed entities, and misread printed page numbers can occur on unconventional layouts.
5. **External service reliability**: Keyless search (`ddgs` and DuckDuckGo HTML) can rate-limit or fail transiently under heavy use, and some news sites block automated extraction or lack usable Wayback snapshots.
6. **In-memory backend job registry**: Subagent job records live only in process memory (`SubagentRegistry`) and reset when the server restarts. Running multiple WSGI worker processes without sticky sessions can cause `GET /api/subagents/jobs/<id>` to return `404` when routed to a different worker.
7. **No automated frontend/E2E test suite yet**: Backend logic has unit and route tests, while browser PDF/OCR/WebGPU workflows still rely on manual testing.
