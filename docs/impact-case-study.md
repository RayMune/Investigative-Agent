# Impact Case Study: Investigative Journalism Agent

## The Problem

Anyone who has worked on a document-heavy investigation knows where the time actually goes. It rarely goes to the writing. It goes to opening dozens or hundreds of PDFs, some of them scanned poorly or lacking consistent page numbering, hunting for a company name or an account reference that appears once on page 312, and then trying to cross-check what you found against public records and news coverage without losing track of where every single fact came from.

Existing general-purpose chat tools help a bit, but they create new problems in a newsroom. Most require uploading source material to a third-party server, which is a non-starter for leaked files, tribunal bundles, or anything that could put a source at risk. They also make it easy to lose the link between a summary sentence and the page it was pulled from. If an editor asks, "Where exactly does it say that?", a plausible-sounding paragraph without a verifiable citation is worse than useless.

## How the Project Evolved

The project started with a straightforward goal: build a local-first document research assistant that helps a reporter query a pile of PDFs and get cited answers back. As development progressed during the fellowship, that idea expanded naturally into a wider investigative workflow.

Once you can read a local archive and pull up the exact passages that matter, the very next thing a journalist asks is: "What has been reported about this outside these files?" That led to two major additions beyond the original scope:

1. **Open-web research with source archiving.** The Flask backend handles keyless web and news search (`ddgs` with a DuckDuckGo HTML fallback), extracts clean article text via `trafilatura` or remote PDFs via `pypdf`, and checks the Wayback Machine automatically when a page returns a 403, hits a dead link, or blocks automated reading.
2. **Parallel research subagents.** Instead of running a single broad query, the reporter can deploy specialized subagents in parallel (`web_scout`, `news_monitor`, `fact_checker`, `entity_profiler`, and `archive_hunter`) through `backend/subagents.py`. Each subagent pursues a distinct angle, pulls readable pages, extracts verbatim sentences that match the query, and feeds deduplicated sources back into the case thread for synthesis.

## What the Prototype Actually Does Today

The current prototype lets a journalist start a case either from a folder of PDFs or from a single question, then work through a four-step flow: choose a model, load and index documents (if any), ask questions and follow up across documents or the open web, and review/export the evidence.

Key technical choices were driven directly by newsroom constraints:

- **Files stay in the browser.** PDF parsing (`pdf.js`), OCR for scanned pages (`tesseract.js` with bundled English language data), section splitting, heading and printed-page detection (`static/js/citations.js`), entity pattern matching (`static/js/entities.js`), and BM25 search indexing (`MiniSearch`) all execute client-side. Parsed sections and fetched web text are stored in `IndexedDB`. Raw PDFs are never uploaded to the Flask server or sent to search engines.
- **Model-agnostic deployment.** Newsrooms do not all have the same hardware, budget, or legal rules. The tool supports three modes from the same UI:
  - In-browser inference on WebGPU using `Transformers.js` (Hugging Face ONNX repositories) or `WebLLM` (MLC-compiled models).
  - Locally hosted OpenAI-compatible servers such as Ollama, LM Studio, `llama.cpp`, or `vLLM`.
  - Cloud APIs (Anthropic, OpenAI, and Google Gemini), with API keys kept in the browser tab and forwarded statelessly by the server without storage or logging.
- **Traceability before polish.** Every generated paragraph is parsed for citation tags (`[P#]` for document passages, `[S#]` for web sources). `static/js/verify.js` checks quoted phrases and key terms against the cited source text and flags unsupported wording as "Check against source". Underneath each model-written answer, a "Key lines" box quotes matching sentences word for word straight from the source text, bypassing the model entirely.
- **Portable reporting artifacts.** Cases export and import as `.case.json` files (excluding API keys). Briefings copy or download as Markdown, print or save as PDF, and export source and entity tables as CSV for spreadsheet work.

## Early Feedback and Honest Limitations

The prototype has been tested internally and shared with Reuters colleagues for feedback. Their response validated the core direction: pairing private document review with structured external research matches how real investigations actually unfold. At the same time, they pointed out concrete areas where the experience still falls short of daily newsroom use:

- The interface and navigation need to be clearer and more intuitive, particularly when switching between document queries, web follow-ups, and subagent settings.
- Processing speed is still heavily tied to the machine running it. OCR on large scanned PDFs, indexing thousands of sections in a browser tab, and running local or WebGPU models can feel slow on modest hardware.
- Small in-browser models (such as 350M to 1B parameter models, including `Qwen2.5 0.5B` or `Qwen3 0.6B`) frequently struggle to follow strict citation rules and can echo prompts or drop details. They are useful for verifying the pipeline works, not for real reporting.

Just as important, there are claims this case study intentionally does not make yet. We have not run controlled time-savings studies, and we do not have quantitative accuracy or hallucination benchmarks across a labeled investigative corpus. Those measurements belong to the next evaluation phase, not before.

## What Comes Next

The next phase focuses on making the tool genuinely usable under deadline pressure rather than adding more features for their own sake:

1. Simplifying navigation and clarifying the distinction between single web searches, document searches, and multi-subagent runs based on colleague feedback.
2. Establishing a repeatable evaluation set (realistic multi-PDF archives with known ground-truth facts, dates, and page references) to measure retrieval recall, citation accuracy, and end-to-end latency across model tiers.
3. Testing OCR and large-archive ingestion limits across typical reporter laptops (8 GB vs 16 GB+ RAM, integrated vs discrete GPUs) to produce concrete hardware guidance.
4. Preparing a pilot deployment guide for newsroom IT teams who want to run the Flask backend behind a production WSGI server with local Ollama/vLLM inference and strict rate limits.

## Summary

This fellowship project did not produce a magic automated reporter, and it was never meant to. What it produced is a working, inspectable prototype showing that you can combine client-side archive analysis, OCR, verifiable page-level citations, parallel research subagents, and flexible model privacy choices in a single lightweight tool. Its value right now is as a concrete foundation for testing, honest evaluation, and newsroom-led iteration.
