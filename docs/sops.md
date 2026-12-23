# Standard Operating Procedures (SOPs)

These procedures govern day-to-day use of the Investigative Journalism Agent during testing and newsroom evaluation. They are written around one non-negotiable principle: the tool speeds up searching, reading, and organizing leads, while journalists and editors stay completely in control of verification and publication decisions.

---

## SOP 1: Creating and Naming an Investigation Workspace

1. Open the app in a supported browser (Chrome or Edge recommended if using WebGPU models).
2. Click **New case** if another investigation is currently active. Do not mix unrelated stories or confidential document sets inside the same case workspace, because search indexes, entity lists, saved web texts, and briefings are scoped per case ID.
3. Choose the appropriate starting point:
   - **Start case from files** for archive-driven investigations where PDFs must be loaded before asking questions.
   - **Start from a question** for open-web reporting where documents may or may not be added later.
4. Give the case a clear, non-sensitive working title. Remember that case metadata is stored in the browser's `localStorage` under the key `ija.v3`, and document chunks/web texts are stored in `IndexedDB` under database `ija`. Avoid using source names or identifying codenames in the title on shared machines.
5. Before loading sensitive material, review the **Where your data goes** notice panel below the case title and confirm the active model mode matches your confidentiality requirements (see SOP 6).

---

## SOP 2: Document Ingestion, OCR, and Indexing

1. Confirm your model backend is configured in **Step 1 (Model)** before starting ingestion.
2. In **Step 2 (Documents)**, drag and drop individual PDFs or an entire folder, or use the file picker buttons.
3. Decide whether to enable **Read scanned pages with OCR**:
   - Leave it **on** for scanned filings, leaked faxes, image-only tribunal records, or mixed bundles. Expect slower processing because `tesseract.js` renders each low-text page (fewer than 40 extracted characters) to canvas at 2x scale and runs OCR locally.
   - Turn it **off** only when you know the PDFs already have embedded text layers and you want fast indexing. Watch the warning banner afterward for any skipped scanned pages so you do not assume an unindexed page contains nothing relevant.
4. Check the **Files** summary after ingestion completes:
   - Confirm every intended file succeeded. Password-protected or corrupted PDFs are recorded with an error message and excluded from the index.
   - Check the total page count, OCR page count, and searchable section count.
5. Remember that ingestion happens inside the browser tab and writes nothing to the Flask server. Wait for indexing to finish before closing or refreshing the tab.
6. When querying the archive, use terms the documents actually use (company names, statutory titles, account labels, dates). Search is keyword-based (`MiniSearch` BM25 with prefix and light fuzzy matching), not semantic vector search. Wrap exact multi-word names or phrases in double quotes for a relevance boost.

---

## SOP 3: Delegating External Research and Subagents

External traffic only leaves the app when you explicitly trigger it. Uploading PDFs and querying your local index never trigger web searches.

1. **Before submitting any external query**, review the exact text in the question or follow-up box:
   - Strip out confidential quotes, unreleased source names, internal file paths, or identifying details from leaked documents.
   - Rephrase sensitive leads into neutral, public-facing search terms.
2. **Single web search (`Search the open web`)**:
   - Use this when you want a focused lookup across general web results, or paste a direct `http://` or `https://` URL to fetch and read one specific page.
   - Inside an existing thread, leaving the follow-up box blank and clicking **Search the open web** runs the original thread question against public search engines.
3. **Parallel subagents (`Deploy subagents`)**:
   - Expand **Research subagents** to review and approve which roles run (`Web Scout`, `News Monitor`, `Fact Checker`, `Entity Profiler`, `Archive Hunter`).
   - Confirm optional constraints before deploying:
     - **Focus entity**: keep it strictly to public individuals, companies, or bodies you are authorized to search externally.
     - **Limit to domains**: restrict searches to specific outlets, regulators, or court portals when helpful (for example `sec.gov, reuters.com`).
     - **News window**: choose `d`, `w`, `m`, or `y` for time-bounded reporting.
     - **Pages read per subagent**: keep modest (2 to 3) during heavy research to avoid rate limiting from free search engines.
4. **Stop or cancel if needed**: Use the **Stop** button on any running turn to abort in-flight polling or model generation. Note that already-dispatched backend search requests may finish on the server worker pool even after the client stops polling.
5. **Respect external access controls**: Do not enable `IJA_ALLOW_PRIVATE_FETCH=1` on shared machines or servers. Leave SSRF protection enabled unless you are deliberately reading a trusted internal test server.

---

## SOP 4: Reviewing and Verifying Findings

Every answer produced by the tool is a starting point for reporting, never a finished fact check.

1. **Click every citation chip before using a claim.** For documents, chips open the exact indexed passage showing filename, detected chapter/volume, printed page (if detected), and PDF page number. For web sources, chips open the original link; saved fetched text is available under **Step 4 (Evidence)**.
2. **Treat warnings seriously:**
   - **Check against source**: Automated verification in `static/js/verify.js` found either a quoted phrase missing verbatim from the cited text or fewer than 50% of meaningful words overlapping the cited passages. Re-read the original document before keeping that sentence.
   - **Empty / echo / uncited warnings**: Usually mean the selected model is too small for the prompt instructions. Switch to a larger model (for example `Qwen3-4B`, `Phi-4-mini`, a 7B+ local model, or an approved cloud model) and re-run.
3. **Cross-check with Key lines.** The verbatim blockquote box under each answer comes straight from the retrieved text, not from the LLM. Use it to verify numbers, dates, spellings, and exact quotes.
4. **Check entity tags manually.** Names appearing under **Names that recur in the documents** and **People and organisations in the answers** are extracted using regex and capitalisation rules. False positives (titles, place names, truncated phrases) and missed names are expected. Being named in a document or search result is never evidence of wrongdoing.
5. **Check archive provenance.** If a web page was fetched via `web.archive.org`, confirm the snapshot date before presenting it as current information.
6. **Review failed reads.** Expand the **Read X pages** disclosure under web and subagent turns to see which URLs failed (paywall, 403, timeout, unsupported content type). Do not assume an unread page agrees with the summary.

---

## SOP 5: Editorial Decision-Making and Publication

1. Reporters and editors remain fully responsible for verifying facts, seeking right of reply, assessing defamation or legal risk, interpreting motive, and deciding what is published.
2. Never paste model-generated prose directly into a story draft without rewriting or verifying every factual claim against primary records.
3. Before exporting a **Briefing** (Markdown, print/PDF, or CSV), uncheck **In briefing** on any exploratory, flawed, or superseded question threads so downstream editors only receive reviewed material.
4. Retain the exported `.case.json` archive or printed briefing only according to your newsroom's record-retention and legal-review policies. Remember that exports can include substantial verbatim excerpts from confidential PDFs and fetched web pages.

---

## SOP 6: Handling Sensitive and Confidential Information

| Model Mode | Where Documents Are Indexed | Where Prompts & Excerpts Go | Suitable For |
|---|---|---|---|
| **In-browser (WebGPU)** | Browser tab (`IndexedDB`) | Stay in browser tab | Confidential or embargoed PDFs (when web search is not used) |
| **Locally hosted (Ollama / LM Studio / vLLM)** | Browser tab (`IndexedDB`) | Relayed through Flask backend to configured local endpoint | Confidential archives on a trusted workstation or internal newsroom LAN |
| **Cloud provider (Anthropic / OpenAI / Google)** | Browser tab (`IndexedDB`) | Relayed through Flask backend to external provider API | Public records, open-web research, or material cleared by editorial/legal policy |

Additional precautions:

1. **API keys**: Leave **Keep keys until this tab is closed** unchecked on shared computers. When checked, keys persist only in `sessionStorage` for that tab and clear when the tab closes. Keys are never written to `localStorage`, `.case.json` exports, or backend logs.
2. **Browser storage cleanup**: When finished with sensitive material on a shared device, open **Cases**, delete the case (which deletes both `localStorage` metadata and `IndexedDB` chunks/texts), and clear browser cache if downloaded model weights or temporary artifacts need to be removed.
3. **Never share `.env` files**: Keep server environment configs (such as custom internal endpoints or CORS origins) out of version control and public ticket threads.
4. **Network exposure**: By default, the Flask server binds to `127.0.0.1:5000`. Do not bind to `0.0.0.0` without newsroom IT approval, HTTPS termination, and rate limits configured (`IJA_RATE_LIMIT_SEARCH_RPM`, `IJA_RATE_LIMIT_READ_RPM`, `IJA_SUBAGENT_RATE_LIMIT_RPM`).

---

## SOP 7: Reporting Bugs, Errors, and Unexpected Outputs

When something breaks or produces questionable results, document enough context for the maintainer to reproduce the issue without exposing confidential sources:

1. **Record the basics**:
   - Date, time, browser name and version, OS, and rough hardware specs (RAM, GPU if using WebGPU).
   - Active model mode (`browser`, `local`, or `cloud`) and exact model identifier.
   - Server health output from `GET /api/health` and (if relevant) `GET /api/status` (cache stats and active limits).
2. **Classify the issue**:
   - *Ingestion / OCR failure*: file page count, whether it is scanned or encrypted, whether OCR was enabled, and exact message in the **Files** list or browser console.
   - *Search / fetch failure*: HTTP status code (e.g., `429` rate limit, `502` search engine failure), whether Wayback fallback ran, and the target domain (redact private URLs).
   - *Subagent partial failure*: job ID, roles enabled, status summary (`completed`/`partial`/`failed`), and per-subagent error message.
   - *Model output issue*: warning badge displayed (`Check against source`, echoed prompt, empty, uncited), whether **Read more widely** was checked, and sanitized query wording.
3. **Sanitize before escalating**: Never attach confidential PDFs, source-identifying screenshots, or API keys to bug reports or public GitHub issues. Replace sensitive names with placeholders when describing query failures.
4. **Escalation**: Send the report to the designated technical maintainer (or open an internal issue repository ticket) and keep any disputed output flagged as unverified until reviewed.
