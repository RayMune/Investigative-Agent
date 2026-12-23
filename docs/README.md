# Fellowship Documentation Package

This directory holds the independent fellowship documentation for the **Investigative Journalism Agent**, separate from the main setup and API guide in the root [README.md](../README.md).

Each document below covers a distinct part of the evaluation package and reflects the actual state of the prototype as built, including what works today, what feedback has surfaced so far, and what still needs formal testing.

## Documents in This Folder

| File | What It Covers |
|---|---|
| [impact-case-study.md](./impact-case-study.md) | Why the tool exists, how the original document assistant grew to include open-web research and parallel subagents, core design trade-offs, early feedback, honest limitations, and next steps. |
| [sops.md](./sops.md) | Practical newsroom Standard Operating Procedures covering workspace creation, local PDF/OCR ingestion, human approval of external queries and subagents, source verification, editorial responsibility, sensitive data handling, and bug reporting. |
| [technical-documentation.md](./technical-documentation.md) | Detailed breakdown of the Flask backend (`backend/`), zero-build ES module frontend (`static/js/`), data flows, IndexedDB/localStorage schema, model context budgets, security controls, configuration, deployment caveats, and known limitations. |
| [testing-validation-feedback.md](./testing-validation-feedback.md) | Current functional status matrix, qualitative feedback from Reuters colleagues, inventory of automated backend tests (`tests/`), available evidence artifacts, and a structured validation protocol for the next phase. |

## Recommended Reading Order

1. Start with the **Impact Case Study** for the reporting problem, project evolution, and overall direction.
2. Read the **SOPs** if you are piloting the prototype with journalists or editors and need clear rules around confidentiality and verification.
3. Read the **Technical Documentation** if you are setting up, auditing, maintaining, or extending the codebase.
4. Read **Testing, Validation and User Feedback Evidence** to see what has been tested, what colleagues flagged, and what still needs quantitative benchmarking.

## Scope Note

These documents describe a working fellowship prototype undergoing evaluation, not a finished production newsroom platform. Core workflows run end to end (local PDF indexing, OCR, BM25 retrieval, citation verification, keyless web/Wayback fetching, parallel research subagents, and flexible model backends), while formal accuracy benchmarks, multi-hardware timing tables, and UX simplifications remain active next steps.

For installation, environment variables, running instructions, and full REST API examples, see the root [README.md](../README.md).
