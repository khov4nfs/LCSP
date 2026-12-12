import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { HumanAnswerExchange } from "../src/features/assessment-runtime/components/molecules/human-answer-exchange";

test("HITL reviewer sees hidden controls and markup as text without changing the stored exchange", () => {
  // The benign fixture covers both agent-authored question and customer-authored answer.
  const exchange = {
    question: "Ai\u202e phụ trách?",
    neededFact: null,
    checked: ["Đã đọc\u200b mã nguồn"],
    impact: [],
    answer: "<span>Công ty\u202e Việt</span>",
  };
  const html = renderToStaticMarkup(<HumanAnswerExchange exchange={exchange} />);
  assert.ok(html.includes("Ai[U+202E] phụ trách?"));
  assert.ok(html.includes("Đã đọc[U+200B] mã nguồn"));
  assert.ok(html.includes("&lt;span&gt;Công ty[U+202E] Việt&lt;/span&gt;"));
  assert.ok(!html.includes("\u202e"));
  assert.equal(exchange.answer, "<span>Công ty\u202e Việt</span>");
});
