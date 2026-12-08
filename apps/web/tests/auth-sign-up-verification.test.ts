import assert from "node:assert/strict";
import test from "node:test";
import { AUTH_ERROR_CODES, PROBLEM_KEYS } from "@lcsp/contracts/auth";

import { POST as signUpPost } from "../src/app/api/auth/sign-up/route.ts";
import { POST as verifyConfirmPost } from "../src/app/api/auth/verify-email/confirm/route.ts";
import { POST as verifyResendPost } from "../src/app/api/auth/verify-email/resend/route.ts";
import {
  toConfirmEmailVerificationOutcome,
  toResendEmailVerificationOutcome,
  toSignInOutcome,
  toSignUpOutcome,
} from "../src/lib/api/auth-client.ts";
import { API_OUTCOME_KINDS } from "../src/lib/api/outcome-kinds.ts";

test("sign-up BFF route does not set a session cookie and returns verification_required in mock mode", async () => {
  const prevMock = process.env.MOCK_MODE;
  process.env.MOCK_MODE = "true";

  try {
    const response = await signUpPost(
      new Request("http://localhost:3000/api/auth/sign-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          display_name: "Test User",
          email: "test@example.com",
          password: "CorrectHorseBattery123!",
        }),
      }),
    );

    assert.equal(response.status, 201);
    assert.equal(response.headers.get("set-cookie"), null);
    const body = (await response.json()) as {
      ok: boolean;
      data?: { verification_required?: boolean };
    };
    assert.equal(body.ok, true);
    assert.equal(body.data?.verification_required, true);
  } finally {
    if (prevMock === undefined) {
      delete process.env.MOCK_MODE;
    } else {
      process.env.MOCK_MODE = prevMock;
    }
  }
});

test("verify-email confirm and resend BFF routes handle mock verification lifecycle", async () => {
  const prevMock = process.env.MOCK_MODE;
  process.env.MOCK_MODE = "true";

  try {
    const invalidConfirm = await verifyConfirmPost(
      new Request("http://localhost:3000/api/auth/verify-email/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "wrong-token" }),
      }),
    );
    assert.equal(invalidConfirm.status, 400);

    const validConfirm = await verifyConfirmPost(
      new Request("http://localhost:3000/api/auth/verify-email/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "mock-verify-token" }),
      }),
    );
    assert.equal(validConfirm.status, 200);

    const resend = await verifyResendPost(
      new Request("http://localhost:3000/api/auth/verify-email/resend", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "test@example.com" }),
      }),
    );
    assert.equal(resend.status, 200);
  } finally {
    if (prevMock === undefined) {
      delete process.env.MOCK_MODE;
    } else {
      process.env.MOCK_MODE = prevMock;
    }
  }
});

test("toSignUpOutcome maps successful registration to verification_required instead of authenticated", () => {
  const outcome = toSignUpOutcome(
    {
      user_id: "user-1",
      verification_required: true,
      expires_at: "2026-12-06T00:00:00.000Z",
    },
    true,
  );
  assert.equal(outcome.kind, API_OUTCOME_KINDS.verificationRequired);
});

test("toSignInOutcome preserves EMAIL_VERIFICATION_REQUIRED error keys instead of falling back to invalidCredentials", () => {
  const outcome = toSignInOutcome(
    {
      problem: {
        code: AUTH_ERROR_CODES.emailVerificationRequired,
        titleKey: PROBLEM_KEYS.emailVerificationRequiredTitle,
        detailKey: PROBLEM_KEYS.emailVerificationRequiredDetail,
      },
    },
    false,
    AUTH_ERROR_CODES.emailVerificationRequired,
  );

  assert.equal(outcome.kind, API_OUTCOME_KINDS.error);
  if (outcome.kind === API_OUTCOME_KINDS.error) {
    assert.equal(outcome.titleKey, PROBLEM_KEYS.emailVerificationRequiredTitle);
    assert.equal(
      outcome.detailKey,
      PROBLEM_KEYS.emailVerificationRequiredDetail,
    );
    assert.equal(outcome.emailVerificationRequired, true);
  }
});

test("email verification outcome mappers distinguish verified, invalid, and requested states", () => {
  assert.equal(
    toConfirmEmailVerificationOutcome({ verified: true }, true).kind,
    API_OUTCOME_KINDS.verified,
  );
  assert.equal(
    toConfirmEmailVerificationOutcome(
      null,
      false,
      AUTH_ERROR_CODES.emailVerificationInvalid,
    ).kind,
    API_OUTCOME_KINDS.invalid,
  );
  assert.equal(
    toResendEmailVerificationOutcome({ requested: true }, true).kind,
    API_OUTCOME_KINDS.requested,
  );
});
