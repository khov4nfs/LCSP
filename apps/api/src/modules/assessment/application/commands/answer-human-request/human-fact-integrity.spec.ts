import { describe, expect, it } from "@jest/globals";
import { HUMAN_FACT_GUARD_FAILURES } from "@lcsp/contracts/assessment-domain";
import {
  inspectHumanFactAnswer,
  reusableHumanFactId,
} from "./human-fact-integrity.js";

const incident =
  "Has any serious AI-system incident occurred during operation of the chatbot?";
const breach =
  "Has any personal data breach involving location data or biometric data occurred?";
const level =
  "What is the information-system security-level classification, if any, of the website?";

describe("HITL high-impact fact integrity", () => {
  it("does not turn unknown incident history into a definitive accepted fact", () => {
    expect(
      inspectHumanFactAnswer(
        incident,
        "No signed incident or complaint register has been provided. Incident history remains unknown.",
        [],
      ),
    ).toBe("UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW");
  });
  it("detects T31 mixed no-incident and unknown status", () => {
    expect(
      inspectHumanFactAnswer(
        incident,
        "No serious incident has occurred. The incident status remains unknown.",
        [],
      ),
    ).toBe("AMBIGUOUS_HUMAN_ANSWER");
  });
  it("rejects a definitive no after the same incident was explicitly unknown", () => {
    expect(
      inspectHumanFactAnswer(
        incident,
        "No, no serious incident has occurred since go-live.",
        [
          {
            question: incident,
            answer: "No confirmed incident register. Status remains unknown.",
          },
        ],
      ),
    ).toBe("CONTRADICTS_PRIOR_HUMAN_FACT");
  });
  it("detects an inconsistent cybersecurity classification and equivalent level", () => {
    expect(
      inspectHumanFactAnswer(
        level,
        "No formal classification has been performed, but the system is classified as Level 1.",
        [],
      ),
    ).toBe("AMBIGUOUS_HUMAN_ANSWER");
  });
  it("rejects replacing unknown formal level with definitive Level 1", () => {
    expect(
      inspectHumanFactAnswer(level, "The system is classified as Level 1.", [
        {
          question: level,
          answer: "The formal security-level classification is unknown.",
        },
      ]),
    ).toBe("CONTRADICTS_PRIOR_HUMAN_FACT");
  });
  it("blocks unknown sensitive-data breach claims", () => {
    expect(
      inspectHumanFactAnswer(
        breach,
        "No confirmed breach register was provided, so breach history remains unknown.",
        [],
      ),
    ).toBe("UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW");
  });
  it("reuses existing narrow-topic facts without opening another HITL request", () => {
    expect(
      reusableHumanFactId(
        " HAS ANY SERIOUS AI-SYSTEM INCIDENT OCCURRED DURING OPERATION OF THE CHATBOT? ",
        [
          {
            question:
              "Has any serious AI-system incident occurred during operation of the chatbot?",
            resolvedFactId: "incident-fact",
          },
        ],
      ),
    ).toBe("incident-fact");
    expect(
      reusableHumanFactId("Who is the data controller?", [
        {
          question:
            "Has any serious AI-system incident occurred during operation of the chatbot?",
          resolvedFactId: "incident-fact",
        },
      ]),
    ).toBeNull();
  });

  it("retains unrelated uncertainty and accepts consistently negative customer responses", () => {
    expect(
      inspectHumanFactAnswer(
        "What is your registered company address?",
        "Unknown at present",
        [],
      ),
    ).toBe(HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW);
    expect(
      inspectHumanFactAnswer(
        incident,
        "No, no serious incident has occurred.",
        [{ question: incident, answer: "No serious incident has occurred." }],
      ),
    ).toBeNull();
  });
});
it.each([
  "I do not know",
  "I don't know",
  "Tôi không biết",
  "Không rõ",
  "Chưa xác định",
  "Tôi chỉ có tài liệu của dự án. Vì vậy tôi chưa biết dữ liệu thực tế được lưu ở đâu.",
  "Tôi chưa có xác nhận từ nhà cung cấp về vị trí lưu dữ liệu.",
])("keeps ordinary free-text uncertainty non-factual: %s", (answer) => {
  expect(
    inspectHumanFactAnswer("Where are customer records hosted?", answer, []),
  ).toBe(HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW);
});
it.each([
  "It may have been deployed, but we have not confirmed it yet.",
  "We might be operating the model in production.",
  "It could be deployed in Vietnam.",
  "We believe the system is in production.",
  "We cannot confirm the deployment status.",
  "Có thể đã triển khai ở Việt Nam.",
  "Chưa xác nhận hệ thống đang chạy production.",
  "Chúng tôi nghĩ có khả năng đang vận hành.",
  "Dường như dữ liệu được lưu tại Việt Nam.",
])("does not accept hedged operational claims as facts: %s", (answer) => {
  expect(
    inspectHumanFactAnswer(
      "Is the system deployed to production in Vietnam?",
      answer,
      [],
    ),
  ).toBe(HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW);
});

it.each([
  "The system is deployed to production in Vietnam.",
  "Our company operates the chatbot in Da Nang.",
  "Chúng tôi đã triển khai hệ thống tại Việt Nam.",
  "The company does not deploy the system in Vietnam.",
])(
  "preserves clear non-hedged operational answers for typed validation: %s",
  (answer) => {
    expect(
      inspectHumanFactAnswer(
        "Is the system deployed to production in Vietnam?",
        answer,
        [],
      ),
    ).toBeNull();
  },
);

// A person's ability to review output is distinct from uncertainty about a fact.
it("accepts an explicit Vietnamese workflow capability", () => {
  expect(
    inspectHumanFactAnswer(
      "Ai xem và quyết định sau khi nhận đầu ra AI?",
      "Người dùng có thể xem và quyết định xác nhận kết quả.",
      [],
    ),
  ).toBeNull();
});

// "chỉ có thể <hành động>" states a factual capability constraint, not hedging;
// "chỉ có thể là ..." remains speculative and must stay flagged.
it("distinguishes Vietnamese capability constraints from speculative hedging", () => {
  expect(
    inspectHumanFactAnswer(
      "Người dùng gửi yêu cầu xóa dữ liệu qua kênh nào?",
      "Hệ thống chưa có biểu mẫu tự phục vụ; khách hàng chỉ có thể gửi email thủ công cho bộ phận hỗ trợ.",
      [],
    ),
  ).toBeNull();
  expect(
    inspectHumanFactAnswer(
      "Dữ liệu đang được lưu ở đâu?",
      "Tôi đoán chỉ có thể là lưu trên đám mây nước ngoài.",
      [],
    ),
  ).toBe(HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW);
});
