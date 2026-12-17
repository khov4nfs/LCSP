import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { act } from "react";
import { RUNTIME_FAILURE_REASONS } from "@lcsp/contracts/assessment";
import { render } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { ConversationNoticeTurn } from "../src/features/assessment-runtime/components/molecules/conversation-notice-turn.tsx";
import {
  CONVERSATION_NOTICE_KINDS,
  CONVERSATION_TURN_KINDS,
  type NoticeTurn,
} from "../src/features/assessment-runtime/types/conversation.types.ts";

const notice = (overrides: Partial<NoticeTurn> = {}): NoticeTurn => ({
  kind: CONVERSATION_TURN_KINDS.NOTICE,
  id: "notice:4",
  sequence: 4,
  at: "2026-11-30T18:04:54.000Z",
  notice: CONVERSATION_NOTICE_KINDS.FAILED,
  blockerReason: null,
  failureReason: null,
  failedRuns: 1,
  superseded: false,
  ...overrides,
});

test("vi: merged superseded failures show count, localized reason and history hint without raw codes", () => {
  act(() => setAppLocale("vi"));
  try {
    const view = render(
      <ConversationNoticeTurn
        turn={notice({
          failedRuns: 5,
          failureReason: RUNTIME_FAILURE_REASONS.CHECKPOINT_NOT_AUTHORIZED,
          superseded: true,
        })}
      />,
    );
    const text = view.textContent ?? "";
    assert.match(text, /5 lượt chạy thất bại/);
    assert.match(text, /Không tiếp tục được từ điểm lưu trước đó\./);
    assert.match(text, /Một lượt chạy sau đó đã hoàn tất\./);
    assert.doesNotMatch(text, /CHECKPOINT_NOT_AUTHORIZED/);
    assert.doesNotMatch(text, /làm mới/);
  } finally {
    act(() => setAppLocale("en"));
  }
});

test("en: an unsuperseded single failure keeps the refresh hint and generic copy", () => {
  act(() => setAppLocale("en"));
  const view = render(<ConversationNoticeTurn turn={notice()} />);
  const text = view.textContent ?? "";
  assert.match(text, /Run failed/);
  assert.match(text, /The assessment could not complete the current step\./);
  assert.match(text, /refresh/);
});

test("en: a completed run shows its marker without a pill", () => {
  act(() => setAppLocale("en"));
  const view = render(
    <ConversationNoticeTurn
      turn={notice({
        notice: CONVERSATION_NOTICE_KINDS.COMPLETED,
        failedRuns: 0,
      })}
    />,
  );
  assert.match(view.textContent ?? "", /Run completed/);
  assert.equal(
    view.querySelector('[data-slot="conversation-notice-pill"]'),
    null,
  );
});

test("a model refusal is explained in both locales", () => {
  // The notice renders from the stable execution reason, without provider payloads.
  try {
    for (const [locale, expected] of [
      ["en", /The AI model declined to generate a response/],
      ["vi", /Mô hình AI từ chối tạo phản hồi/],
    ] as const) {
      act(() => setAppLocale(locale));
      const view = render(
        <ConversationNoticeTurn turn={notice({ failureReason: RUNTIME_FAILURE_REASONS.MODEL_REFUSAL })} />,
      );
      assert.match(view.textContent ?? "", expected);
      assert.doesNotMatch(view.textContent ?? "", /MODEL_REFUSAL/);
    }
  } finally {
    act(() => setAppLocale("en"));
  }
});
