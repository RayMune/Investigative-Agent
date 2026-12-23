# Testing, Validation and User Feedback Evidence

This document records the current testing status, qualitative feedback received during the fellowship (including from Reuters colleagues), available evidence artifacts, and the validation plan for moving the prototype toward wider newsroom evaluation.

---

## 1. Current Testing Status

The application is a working prototype actively undergoing manual and structured functional testing. Rather than overclaiming readiness, the table below separates what has been verified functionally from what still needs formal measurement.

| Area | Current Status | Notes |
|---|---|---|
| **PDF upload & text extraction** | Functionally working | Verified client-side reading via `pdf.js` and multi-file/folder drag-and-drop without uploading files. |
| **OCR on scanned pages** | Functionally working | Runs locally via `tesseract.js` for pages with fewer than 40 extracted characters; English data bundled. Processing time scales steeply with page count and page resolution. |
| **Sectioning, headings & BM25 indexing** | Functionally working | Splits into ~1,100-character overlapping chunks, detects common headings/page numbers, and indexes into `MiniSearch` + `IndexedDB`. |
| **In-browser model inference (WebGPU)** | Functionally working (hardware-dependent) | Verified loading and inference paths for WebLLM and Transformers.js workers. Tiny models (under ~1.5B, e.g., `Qwen2.5 0.5B`) prove the pipeline runs but struggle with citation discipline. |
| **Local server & cloud LLM relay** | Implemented & unit-tested (mocked) | Supports Ollama/LM Studio/vLLM and Anthropic/OpenAI/Google Gemini with stateless key forwarding and structured error mapping. |
| **External web search & Wayback fallback** | Implemented & unit-tested (mocked) | Keyless `ddgs` search with DuckDuckGo HTML fallback, `trafilatura`/`pypdf` extraction, and Wayback snapshot fallback on 403/dead pages. |
| **Parallel research subagents** | Implemented & unit-tested (mocked) | Five specialized roles execute concurrently on a thread pool, deduplicate URLs, survive partial failures, and track live status in the browser UI. |
| **Citation verification & Key lines** | Functionally working | Checks quoted strings and word overlap against cited passages; flags unsupported wording as "Check against source"; surfaces verbatim quotes independently of the model. |
| **Case persistence, briefing & CSV export** | Implemented | `localStorage` + `IndexedDB` persistence, `.case.json` export/import, Markdown/print briefing, and sources/entities CSV export. |
| **Quantitative accuracy benchmarks** | Not yet established | No labeled gold-standard investigative evaluation set has been scored yet. |
| **Formal latency / hardware matrix** | Not yet established | Performance observations are qualitative so far; timed runs across standardized hardware tiers are planned. |
| **Automated browser E2E tests** | Not yet established | Backend unit and API route tests exist under `tests/`; Playwright/browser automation is future work. |

---

## 2. User Feedback (Reuters Colleagues)

Feedback was collected from Reuters colleagues who engaged with the working prototype during the fellowship. Their comments surfaced both clear strengths and practical friction points:

### What Resonated

- **Combining private documents with external research.** Colleagues highlighted the practical value of keeping a single investigation thread that starts inside an archive of PDFs and branches out to verify or expand leads on the open web, rather than juggling disconnected tools.
- **Flexible model privacy choices.** Offering browser-based and local options alongside cloud APIs was seen as relevant for real newsroom workflows where confidentiality varies sharply from story to story.
- **Citation visibility.** Linking paragraphs directly to inspectable source passages and verbatim key lines aligns well with newsroom fact-checking expectations.

### Areas Flagged for Improvement

- **Interface intuitiveness and navigation.** Colleagues noted that navigating the interface could be clearer and more intuitive. First-time users need simpler signposting across the workflow steps, clearer distinction between single searches and multi-subagent runs, and less visual friction when moving between settings and reading answers.
- **Processing speed on large archives and local models.** Running OCR, indexing large document sets in the browser, and waiting on local/WebGPU inference remain noticeable bottlenecks on everyday laptops.
- **Model guidance.** Setting realistic expectations around model size upfront is essential so testers do not judge the workflow using a tiny model like `Qwen2.5 0.5B` and assume retrieval itself is broken.

---

## 3. Automated Backend Test Coverage (`tests/`)

A backend test suite using Python's standard `unittest` framework (also compatible with `pytest`) covers core server modules and API contracts using mocked external calls so tests run offline and deterministically:

- `tests/test_cache_and_ratelimit.py`: LRU eviction, TTL expiry, hit/miss counters, cache clear, unlimited vs enforced sliding-window rate limits, and reset behavior.
- `tests/test_text_utils.py`: Whitespace normalization, truncation, `site_of()` stripping `www.`, integer clamping, domain sanitization, and HTTP URL validation.
- `tests/test_security.py`: Blocking non-HTTP schemes, loopback/private/link-local IPs, permitting private fetches only when `IJA_ALLOW_PRIVATE_FETCH=1`, local endpoint validation, and redirect-loop capping.
- `tests/test_search.py`: Empty-query rejection, deduplication, caching, `site:` filter formatting, `ddgs` to DuckDuckGo HTML fallback, and HTTP `502` on total failure.
- `tests/test_extractor.py`: BeautifulSoup fallback when `trafilatura` is unavailable, Wayback Machine fallback on HTTP 403, and page caching.
- `tests/test_subagents.py`: Role catalog, invalid-role rejection, query planning with entity/site/timelimit/PDF boost, clamping, verbatim excerpt extraction, parallel deduplication, partial-failure resilience, registry eviction, synchronous `/api/subagents/run`, async `/api/subagents/dispatch` polling, `404` unknown job, and `429` rate limit.
- `tests/test_llm_relay.py`: Unknown provider rejection, retry without `response_format` for OpenAI-compatible servers, filtering Gemini `thought` parts, and local `/models` listing.
- `tests/test_routes.py`: Security headers on `/`, `/api/health`, `/api/status`, `/api/cache/clear`, search rate limiting (`429` + `Retry-After`), `/api/read` validation, `/api/llm` validation (`400`/`401`), and JSON `404` handling.

To run the suite in a configured environment:

```bash
pytest -v
```

or with the standard library runner:

```bash
python -m unittest discover -s tests -v
```

*(Note: During the latest documentation and refactoring pass inside a restricted sandbox without Python installed, the test files were audited statically for imports and syntax patterns, not executed there. Always run the test command above in your local `.venv` after setup.)*

---

## 4. Available Evidence Artifacts

Evidence currently supporting the fellowship evaluation includes:

1. **Working prototype source code** in the repository (`app.py`, `backend/`, `static/`, `tests/`), with clean modular separation and version history in Git.
2. **Modular architecture and API surface** documented in `docs/technical-documentation.md` and the root `README.md`.
3. **Screenshots and walkthrough captures** of the core interface and investigation workflows (start screen, model setup, document ingestion stages, cited answers with key lines, subagent launcher and live cards, briefing modal).
4. **Development records** captured via Git commits showing the evolution from a single-file document assistant into a modular tool with web research, Wayback fallback, and parallel subagents.
5. **Journalist feedback notes** from Reuters colleagues highlighting both the promise of combined document/web research and concrete UX and performance gaps.

---

## 5. Planned Validation Protocol

Before recommending broader newsroom rollout, the next validation round should measure five areas systematically:

### 5.1 Usability Testing
- Recruit 5 to 8 reporters who have never seen the tool.
- Assign standardized tasks (create a case, load a mixed scanned/text PDF bundle, run a document query, verify one citation, deploy subagents on a public company, export a Markdown briefing).
- Track task completion without assistance, time to first verified answer, confusion points in navigation, and perceived clarity of privacy warnings.

### 5.2 Accuracy and Source Traceability
- Build a small benchmark archive of public documents (for example public inquiry reports, regulatory filings, and court PDFs) with 30 to 50 known Q&A pairs containing exact dates, figures, names, and page references.
- Score across three model tiers (in-browser 4B, local 7B-14B, cloud flagship):
  - **Retrieval recall@k**: Did the expected page appear in the retrieved passages?
  - **Citation precision**: Does the clicked chip actually support the sentence attached to it?
  - **Unsupported-claim catch rate**: How reliably does `supported()` in `verify.js` catch altered numbers, invented quotes, or wrong attributions?
  - **Abstention quality**: Does the model say the documents do not answer the question when the fact is absent?

### 5.3 Performance Across Hardware Tiers
- Benchmark ingestion time (text-only vs scanned OCR), indexing time, and time-to-first-answer on:
  - Standard newsroom laptop (integrated GPU, 8 to 16 GB RAM).
  - High-spec laptop (16 to 32 GB RAM, discrete GPU or Apple Silicon).
  - Local server setup (Ollama/vLLM on dedicated GPU) vs cloud API relay.

### 5.4 Security and Privacy Review
- Confirm via browser DevTools Network tab and server logs that no PDF bytes leave the browser during ingestion and local queries.
- Confirm API keys do not appear in server logs, `localStorage`, or `.case.json` exports.
- Test SSRF blocking against `localhost`, `127.0.0.1`, RFC 1918 ranges, cloud metadata IPs (`169.254.169.254`), and redirect chains pointing internally.
- Verify rate limiting behavior (`429` + `Retry-After`) under burst requests when deployed behind a production WSGI server.

### 5.5 Operational Reliability
- Document real-world search failure rates and Wayback fallback hit rates across 50 representative journalistic queries.
- Record multi-worker deployment notes (specifically regarding in-memory `SubagentRegistry` state when using Gunicorn).
