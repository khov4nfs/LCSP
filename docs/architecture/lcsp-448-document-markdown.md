# LCSP-448: local document conversion and evidence boundary

- Code graph: Graphify (offline AST only).
- Non-legal repository PDF and DOCX: Microsoft MarkItDown 0.1.10, isolated environment, wheel checksum and build dependency fingerprint. The current scope is PDF/DOCX; other upstream formats are not enabled.
- Existing pypdf / hardened OOXML extraction only locates original pages, paragraphs and table cells and hashes their extracted text. Do not use it as a replacement Markdown engine when MarkItDown fails.
- The source bytes and pinned paths are immutable. Derived Markdown and receipt files live only under /workspace/runtime/document-markdown. A failed conversion never creates a successful receipt.
- The document-wide Markdown section is not aligned to original page/paragraph coordinates. The separate verification view makes that limitation explicit. Root and native Researcher read both via the existing read_file interface.
- No OCR, cloud converter, model call, MCP service, or change to the managed legal source pipeline.
- API and Worker reject line-based REPOSITORY_SOURCE evidence for PDF/DOCX. Direct accepted document evidence is not yet supported: a distinct typed locator contract, immutable hash verification, semantic verifier hydration, API source retrieval and UI/report rendering are required together before enabling it.
- Build-time smoke tests and actual Docker integration verify the real upstream converter rather than just a model-scripted or parser-double unit test. Unit tests isolate the LCSP cache and provenance invariants.

Resource policy: 10 MiB original file, 100 PDF pages, 2000 DOCX blocks, 2048 ZIP members, 64 MiB declared expanded archive size, 256000 extracted characters, 2 MiB artifact, 32 cache entries. Sandbox default network is none. The parser subprocess is additionally time/memory bounded. Dependency versions beyond the direct MarkItDown wheel are resolved at build time, not a fully reproducible transitive lock; the resolved version fingerprint prevents cache reuse across different installed sets.
