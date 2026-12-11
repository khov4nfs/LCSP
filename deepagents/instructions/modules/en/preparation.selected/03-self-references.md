## Self-references and document-header phrases (NEVER mark LEGAL_REVIEW_REQUIRED)

1. **"Luật này" / "Nghị định này" ("this Law" / "this Decree"):** Any self-reference such as "theo quy định của Luật này" or "tại Nghị định này" refers to the current document itself. Do **NOT** treat it as a missing citation or ambiguity.
   - Example: `"Cản trở cơ chế giám sát ... theo quy định của Luật này"` -> Keep `COVERED_BY_ASSESSMENT_RULES` with a general actor and open scope (`unresolvedConditionBindings` if needed); **NEVER** emit `LEGAL_REVIEW_REQUIRED:`.
2. **Repeating a phrase X that already appears in the document's header/title:** If the document title/header contains phrase `X` (e.g., `"Luật Trí tuệ nhân tạo"`), and a provision inside that document repeats `X` (e.g., `"quy định biện pháp thi hành Luật Trí tuệ nhân tạo về trách nhiệm minh bạch"`), the provision is merely reciting the document's subject matter. Do **NOT** treat `X` as an unpinned missing statute or mark `LEGAL_REVIEW_REQUIRED:`.
   - If the provision states a verifiable technical duty/prohibition, classify it as `COVERED_BY_ASSESSMENT_RULES`. If it is purely introductory framing with no technical duty, classify it as `NON_ASSESSABLE` with a factual reason (e.g., introductory scope statement), **NOT** `LEGAL_REVIEW_REQUIRED:`.

