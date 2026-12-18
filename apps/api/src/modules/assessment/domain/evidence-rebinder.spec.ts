/**
 * Golden vector, generated with the real Python the agents run (Python 3.13):
 *
 *   import hashlib
 *   LS, FF = chr(0x2028), chr(0x0C)
 *   GREEK = chr(0x3B1) + chr(0x3B2) + chr(0x3B3)   # alpha beta gamma
 *   EACUTE = chr(0xE9)
 *   text = "line one\r\n" + GREEK + " caf" + EACUTE + FF + "second" + LS + "third\nfourth\r\n"
 *   lines = text.encode("utf-8").decode("utf-8", errors="replace").splitlines()
 *   # lines == ['line one', GREEK + ' caf' + EACUTE, 'second', 'third', 'fourth']
 *   h = lambda s, e: "sha256:" + hashlib.sha256("\n".join(lines[s - 1 : e]).encode()).hexdigest()
 *   h(2, 4) -> sha256:076d097e...121f0e   h(1, 5) -> sha256:413a67a3...f341   h(5, 5) -> sha256:dc81b1d3...af63
 *   # invalid UTF-8 b"ok" + bytes([0xFF]) + b"bad\r\nnext\r\n" decodes to ['ok' + U+FFFD + 'bad', 'next']
 *   # h(1, 2) -> sha256:8885ece6...016b
 *
 * The non-ASCII characters are built from code points below so the fixture is unambiguous.
 */
import {
  excerptSha256,
  rebindSourceEvidence,
  type RebindInput,
} from "./evidence-rebinder.js";
import { pythonSplitlines } from "./python-splitlines.js";

const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const FORM_FEED = String.fromCodePoint(0x0c);
const GREEK = String.fromCodePoint(0x3b1, 0x3b2, 0x3b3);
const E_ACUTE = String.fromCodePoint(0xe9);
const REPLACEMENT = String.fromCodePoint(0xfffd);
const PYTHON_TEXT = `line one\r\n${GREEK} caf${E_ACUTE}${FORM_FEED}second${LINE_SEPARATOR}third\nfourth\r\n`;

describe("excerptSha256 (Python-compatible)", () => {
  const lines = pythonSplitlines(PYTHON_TEXT);

  it("splits the golden fixture like Python", () => {
    expect(lines).toEqual([
      "line one",
      `${GREEK} caf${E_ACUTE}`,
      "second",
      "third",
      "fourth",
    ]);
  });

  it.each([
    [
      2,
      4,
      "sha256:076d097e23f53d843b91c0f6a9cc0b3dfb1ef7eca000aaa62daa553f85121f0e",
    ],
    [
      1,
      5,
      "sha256:413a67a3a49e7e9d9a5e31f3d9bb00b39f73aabf0eab12c23f5e33d7aff8f341",
    ],
    [
      5,
      5,
      "sha256:dc81b1d371a4072be7fcfc3e1939f5bddae8bdc168846a50a78face975b9af63",
    ],
  ])("matches the Python digest for lines %i-%i", (start, end, expected) => {
    expect(excerptSha256(lines, start, end)).toBe(expected);
  });

  it("hashes invalid UTF-8 after replacement exactly like Python", () => {
    expect(
      excerptSha256(pythonSplitlines(`ok${REPLACEMENT}bad\r\nnext\r\n`), 1, 2),
    ).toBe(
      "sha256:8885ece613d097f8fef4dad9e345ef69087a82b8cd15820dc3546651ac6e016b",
    );
  });
});

function fileOf(
  count: number,
  overrides: Record<number, string> = {},
): string[] {
  return Array.from(
    { length: count },
    (_, index) => overrides[index + 1] ?? `statement ${index + 1};`,
  );
}

const ORIGINAL = fileOf(80, {
  50: "audit.record()",
  51: "return result",
});
const EVIDENCE_HASH = excerptSha256(ORIGINAL, 50, 51);
const OLD_PATH = "src/billing/service.ts";
const NEW_PATH = "src/billing/invoice-service.ts";

function input(
  target: string[],
  overrides: Partial<RebindInput> = {},
): RebindInput {
  return {
    evidence: {
      path: OLD_PATH,
      startLine: 50,
      endLine: 51,
      excerptSha256: EVIDENCE_HASH,
    },
    targetContent: target.join("\n"),
    targetPath: OLD_PATH,
    renameMap: new Map(),
    sourcePathPrefix: null,
    ...overrides,
  };
}

describe("rebindSourceEvidence", () => {
  it("keeps the position when the same lines still hash equal", () => {
    expect(rebindSourceEvidence(input(ORIGINAL))).toEqual({
      ok: true,
      path: OLD_PATH,
      startLine: 50,
      endLine: 51,
      moved: false,
    });
  });

  it("follows the excerpt when 20 lines were inserted above it", () => {
    const inserted = [
      ...fileOf(20).map((_, i) => (i % 2 ? "" : `// note ${i}`)),
      ...ORIGINAL,
    ];
    expect(rebindSourceEvidence(input(inserted))).toEqual({
      ok: true,
      path: OLD_PATH,
      startLine: 70,
      endLine: 71,
      moved: true,
    });
  });

  it("prefers the unchanged position even when the same lines also appear elsewhere", () => {
    const target = [...ORIGINAL, "audit.record()", "return result"];
    expect(rebindSourceEvidence(input(target))).toMatchObject({
      ok: true,
      startLine: 50,
      endLine: 51,
      moved: false,
    });
  });

  it("is ambiguous when the moved excerpt appears twice", () => {
    const shifted = [
      "// inserted",
      ...ORIGINAL,
      "audit.record()",
      "return result",
    ];
    expect(rebindSourceEvidence(input(shifted))).toEqual({
      ok: false,
      reason: "AMBIGUOUS",
    });
  });

  it("does not find an excerpt whose cited lines were edited", () => {
    const edited = fileOf(80, {
      50: "audit.record(ctx)",
      51: "return result",
    });
    expect(rebindSourceEvidence(input(edited))).toEqual({
      ok: false,
      reason: "HASH_NOT_FOUND",
    });
  });

  it("does not find an excerpt in a file that became shorter than the range", () => {
    expect(rebindSourceEvidence(input(fileOf(10)))).toEqual({
      ok: false,
      reason: "HASH_NOT_FOUND",
    });
  });

  it("rejects the document sentinel range instead of guessing", () => {
    expect(
      rebindSourceEvidence(
        input(ORIGINAL, {
          evidence: {
            path: OLD_PATH,
            startLine: 0,
            endLine: 0,
            excerptSha256: EVIDENCE_HASH,
          },
        }),
      ),
    ).toEqual({ ok: false, reason: "HASH_NOT_FOUND" });
  });

  it("finds the excerpt at the renamed path", () => {
    expect(
      rebindSourceEvidence(
        input(ORIGINAL, {
          targetPath: NEW_PATH,
          renameMap: new Map([[OLD_PATH, NEW_PATH]]),
        }),
      ),
    ).toEqual({
      ok: true,
      path: NEW_PATH,
      startLine: 50,
      endLine: 51,
      moved: false,
    });
  });

  it("applies the rename map to the evidence path when the caller passes the old path", () => {
    expect(
      rebindSourceEvidence(
        input(["// header", ...ORIGINAL], {
          renameMap: new Map([[OLD_PATH, NEW_PATH]]),
        }),
      ),
    ).toMatchObject({
      ok: true,
      path: NEW_PATH,
      startLine: 51,
      moved: true,
    });
  });

  it("rejects content that does not belong to the resolved path", () => {
    expect(
      rebindSourceEvidence(
        input(ORIGINAL, {
          targetPath: "src/other/unrelated.ts",
          renameMap: new Map([[OLD_PATH, NEW_PATH]]),
        }),
      ),
    ).toEqual({ ok: false, reason: "HASH_NOT_FOUND" });
  });

  it("rejects a renamed path outside the source scope prefix", () => {
    expect(
      rebindSourceEvidence(
        input(ORIGINAL, {
          targetPath: "vendor/service.ts",
          renameMap: new Map([[OLD_PATH, "vendor/service.ts"]]),
          sourcePathPrefix: "src",
        }),
      ),
    ).toEqual({ ok: false, reason: "PATH_OUT_OF_SCOPE" });
  });

  it("matches the scope prefix on whole path segments only", () => {
    expect(
      rebindSourceEvidence(input(ORIGINAL, { sourcePathPrefix: "src/bill" })),
    ).toEqual({ ok: false, reason: "PATH_OUT_OF_SCOPE" });
    expect(
      rebindSourceEvidence(
        input(ORIGINAL, { sourcePathPrefix: "src/billing" }),
      ),
    ).toMatchObject({ ok: true });
  });

  it("hashes a CRLF file like the agent would", () => {
    const crlf = ORIGINAL.join("\r\n") + "\r\n";
    expect(
      rebindSourceEvidence(input([], { targetContent: crlf })),
    ).toMatchObject({ ok: true, startLine: 50, endLine: 51, moved: false });
    const shifted = ["// header", ...ORIGINAL].join("\r\n") + "\r\n";
    expect(
      rebindSourceEvidence(input([], { targetContent: shifted })),
    ).toMatchObject({ ok: true, startLine: 51, endLine: 52, moved: true });
  });

  it("slides a single-line window", () => {
    expect(
      rebindSourceEvidence(
        input(["// header", ...ORIGINAL], {
          evidence: {
            path: OLD_PATH,
            startLine: 50,
            endLine: 50,
            excerptSha256: excerptSha256(ORIGINAL, 50, 50),
          },
        }),
      ),
    ).toMatchObject({ ok: true, startLine: 51, endLine: 51, moved: true });
  });
});
