import { CODE_CHANGE_CLASSES } from "@lcsp/contracts/assessment-domain";
import { NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL } from "../config/new-capability-signals.config.js";
import { CLASSIFIABLE_FILE_STATUSES } from "../types/change-classifier.types.js";
import {
  classifyChangedFile,
  detectNewCapabilitySignals,
  isCosmeticOnly,
  supportsCosmeticComparison,
} from "./change-classifier.js";

const { ADDED, REMOVED, MODIFIED, RENAMED } = CLASSIFIABLE_FILE_STATUSES;

describe("supportsCosmeticComparison", () => {
  it("is true only for languages with a canonical form", () => {
    for (const path of [
      "a.ts",
      "B.TSX",
      "c.js",
      "d.jsx",
      "e.mjs",
      "f.cjs",
      "g.json",
    ]) {
      expect(supportsCosmeticComparison(path)).toBe(true);
    }
    for (const path of ["a.py", "b.go", "Makefile", "c.yaml"]) {
      expect(supportsCosmeticComparison(path)).toBe(false);
    }
  });
});

describe("isCosmeticOnly", () => {
  it("treats whitespace, indentation, blank-line and comment-only TS edits as cosmetic", () => {
    const before =
      "const a = 1;\nfunction f(x: number) {\n  return x + a;\n}\n";
    const after =
      "// explain\nconst   a = 1 ;\n\n\nfunction f(x: number) {\n\t/* why */ return x+a\n}\n";
    expect(isCosmeticOnly("src/a.ts", before, after)).toBe(true);
  });

  it("supports tsx, js, jsx, mjs and cjs", () => {
    for (const name of ["a.tsx", "a.js", "a.jsx", "a.mjs", "a.cjs"]) {
      expect(isCosmeticOnly(name, "const a = 1;", "const a  =  1; // c")).toBe(
        true,
      );
    }
  });

  it("is not cosmetic when a statement is added", () => {
    expect(isCosmeticOnly("a.ts", "const a = 1;", "const a = 1;\nrun();")).toBe(
      false,
    );
  });

  it("is not cosmetic when only the quote style of a string literal changes (conservative)", () => {
    expect(isCosmeticOnly("a.ts", "const a = 'x';", 'const a = "x";')).toBe(
      false,
    );
  });

  it("is not cosmetic when a numeric literal is respelled (conservative)", () => {
    expect(isCosmeticOnly("a.ts", "const a = 0x10;", "const a = 16;")).toBe(
      false,
    );
  });

  it("is not cosmetic when an identifier is renamed", () => {
    expect(isCosmeticOnly("a.ts", "const a = 1;", "const b = 1;")).toBe(false);
  });

  it("is not cosmetic when imports are reordered", () => {
    expect(
      isCosmeticOnly(
        "a.ts",
        'import a from "a";\nimport b from "b";\n',
        'import b from "b";\nimport a from "a";\n',
      ),
    ).toBe(false);
  });

  it("is not cosmetic when either side has a syntax error", () => {
    expect(isCosmeticOnly("a.ts", "const a = ;", "const a = ;")).toBe(false);
    expect(isCosmeticOnly("a.ts", "const a = 1;", "const a = (1;")).toBe(false);
  });

  it("is never cosmetic for languages without a parser", () => {
    for (const name of ["a.py", "a.go", "a.java", "a.rb", "Makefile"]) {
      expect(isCosmeticOnly(name, "x = 1", "x  =  1")).toBe(false);
    }
  });

  it("treats JSON whitespace changes as cosmetic but key reordering as not", () => {
    expect(
      isCosmeticOnly("a.json", '{"a":1,"b":2}', '{\n  "a": 1,\n  "b": 2\n}'),
    ).toBe(true);
    expect(isCosmeticOnly("a.json", '{"a":1,"b":2}', '{"b":2,"a":1}')).toBe(
      false,
    );
    expect(isCosmeticOnly("a.json", '{"a":1}', "{broken")).toBe(false);
  });

  it("is not cosmetic when a JSON number loses precision on parse", () => {
    expect(
      isCosmeticOnly(
        "a.json",
        '{"id":12345678901234567890}',
        '{"id":12345678901234567891}',
      ),
    ).toBe(false);
  });

  it("is not cosmetic when a shebang line changes", () => {
    expect(
      isCosmeticOnly(
        "a.js",
        "#!/usr/bin/env node\nrun();",
        "#!/usr/bin/env bun\nrun();",
      ),
    ).toBe(false);
  });
});

describe("classifyChangedFile", () => {
  const modified = (path: string, oldContent?: string, newContent?: string) =>
    classifyChangedFile({
      path,
      status: MODIFIED,
      oldContent,
      newContent,
      patchAvailable: true,
    });

  it("classifies infrastructure paths", () => {
    for (const path of [
      "Dockerfile",
      "services/api/Dockerfile.prod",
      "docker-compose.yml",
      "docker-compose.override.yaml",
      "infra/main.tf",
      "k8s/deploy.yaml",
      "deploy/helm/values.yaml",
      ".github/workflows/ci.yml",
    ]) {
      expect(modified(path, "a", "b").changeClass).toBe(
        CODE_CHANGE_CLASSES.INFRASTRUCTURE,
      );
    }
  });

  it("classifies dependency manifests and lockfiles", () => {
    for (const path of [
      "package.json",
      "apps/api/package.json",
      "pnpm-lock.yaml",
      "package-lock.json",
      "yarn.lock",
      "go.mod",
      "go.sum",
      "requirements.txt",
      "requirements-dev.txt",
      "pyproject.toml",
      "Pipfile",
      "Pipfile.lock",
      "pom.xml",
      "build.gradle",
      "build.gradle.kts",
      "Cargo.toml",
      "Cargo.lock",
      "Gemfile",
      "Gemfile.lock",
      "composer.json",
      "composer.lock",
    ]) {
      expect(modified(path, "a", "b").changeClass).toBe(
        CODE_CHANGE_CLASSES.DEPENDENCY,
      );
    }
  });

  it("does not mistake ordinary source files containing 'lock' for lockfiles", () => {
    expect(
      modified("src/block.ts", "const a = 1;", "const a = 2;").changeClass,
    ).toBe(CODE_CHANGE_CLASSES.SOURCE);
  });

  it("classifies configuration paths", () => {
    for (const path of [
      ".env",
      ".env.production",
      "config/app.ts",
      "apps/api/config/db.json",
      "webpack.config.js",
      "feature-flags.json",
      "settings.yaml",
      "settings.yml",
      "settings.toml",
      "settings.ini",
    ]) {
      expect(modified(path, "a", "b").changeClass).toBe(
        CODE_CHANGE_CLASSES.CONFIGURATION,
      );
    }
  });

  it("classifies docs, tests and static assets as non-executable", () => {
    for (const path of [
      "README.md",
      "docs/guide.mdx",
      "notes.txt",
      "spec.rst",
      "docs/anything.ts",
      "src/a.spec.ts",
      "src/a.test.tsx",
      "src/__tests__/a.ts",
      "tests/helper.py",
      "public/logo.png",
      "public/icon.svg",
      "public/font.woff2",
    ]) {
      expect(modified(path, "a", "b").changeClass).toBe(
        CODE_CHANGE_CLASSES.NON_EXECUTABLE,
      );
    }
  });

  it("keeps infrastructure above dependency above configuration above non-executable", () => {
    expect(
      modified(".github/workflows/requirements.txt", "a", "b").changeClass,
    ).toBe(CODE_CHANGE_CLASSES.INFRASTRUCTURE);
    expect(modified("docs/package.json", "a", "b").changeClass).toBe(
      CODE_CHANGE_CLASSES.DEPENDENCY,
    );
    expect(modified("docs/config/guide.md", "a", "b").changeClass).toBe(
      CODE_CHANGE_CLASSES.CONFIGURATION,
    );
  });

  it("never downgrades a path class on a cosmetic result", () => {
    expect(
      modified("package.json", '{"a":1}', '{\n  "a": 1\n}').changeClass,
    ).toBe(CODE_CHANGE_CLASSES.DEPENDENCY);
    expect(modified("Dockerfile", "FROM a", "FROM  a").changeClass).toBe(
      CODE_CHANGE_CLASSES.INFRASTRUCTURE,
    );
  });

  it("classifies a cosmetic-only code edit as COSMETIC", () => {
    const result = modified(
      "src/a.ts",
      "const a = 1;",
      "const a  = 1; // note",
    );
    expect(result.changeClass).toBe(CODE_CHANGE_CLASSES.COSMETIC);
    expect(result.path).toBe("src/a.ts");
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("classifies a behavioural edit as SOURCE", () => {
    expect(
      modified("src/a.ts", "const a = 1;", "const a = 2;").changeClass,
    ).toBe(CODE_CHANGE_CLASSES.SOURCE);
  });

  it("classifies Python, Go and Java edits as SOURCE (no parser)", () => {
    for (const path of ["a.py", "a.go", "A.java"]) {
      expect(modified(path, "x = 1", "x  =  1").changeClass).toBe(
        CODE_CHANGE_CLASSES.SOURCE,
      );
    }
  });

  it("classifies a modified code file without a patch as UNKNOWN", () => {
    expect(
      classifyChangedFile({
        path: "src/a.ts",
        status: MODIFIED,
        oldContent: "const a = 1;",
        newContent: "const a  = 1;",
        patchAvailable: false,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.UNKNOWN);
  });

  it("classifies a modified code file with missing content as UNKNOWN", () => {
    expect(modified("src/a.ts", undefined, "const a = 1;").changeClass).toBe(
      CODE_CHANGE_CLASSES.UNKNOWN,
    );
    expect(modified("src/a.ts", "const a = 1;", undefined).changeClass).toBe(
      CODE_CHANGE_CLASSES.UNKNOWN,
    );
  });

  it("classifies added and removed code files as SOURCE", () => {
    expect(
      classifyChangedFile({
        path: "src/new.ts",
        status: ADDED,
        newContent: "x",
        patchAvailable: true,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.SOURCE);
    expect(
      classifyChangedFile({
        path: "src/old.ts",
        status: REMOVED,
        patchAvailable: true,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.SOURCE);
  });

  it("classifies a 100% rename with identical bytes as RENAMED_IDENTICAL", () => {
    expect(
      classifyChangedFile({
        path: "src/b.ts",
        oldPath: "src/a.ts",
        status: RENAMED,
        oldContent: "const a = 1;",
        newContent: "const a = 1;",
        patchAvailable: false,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.RENAMED_IDENTICAL);
  });

  it("classifies a rename with edits as SOURCE, even when the edit is cosmetic", () => {
    expect(
      classifyChangedFile({
        path: "src/b.ts",
        oldPath: "src/a.ts",
        status: RENAMED,
        oldContent: "const a = 1;",
        newContent: "const a = 2;",
        patchAvailable: true,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.SOURCE);
    expect(
      classifyChangedFile({
        path: "src/b.ts",
        oldPath: "src/a.ts",
        status: RENAMED,
        oldContent: "const a = 1;",
        newContent: "const a  = 1;",
        patchAvailable: true,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.SOURCE);
  });

  it("classifies a rename whose bytes cannot be compared as UNKNOWN", () => {
    expect(
      classifyChangedFile({
        path: "src/b.ts",
        oldPath: "src/a.ts",
        status: RENAMED,
        patchAvailable: false,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.UNKNOWN);
  });

  it("lets a stronger old-path class win on rename and never hides code behind docs", () => {
    expect(
      classifyChangedFile({
        path: "src/a.ts",
        oldPath: "config/a.ts",
        status: RENAMED,
        oldContent: "x",
        newContent: "x",
        patchAvailable: false,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.CONFIGURATION);
    expect(
      classifyChangedFile({
        path: "docs/a.ts",
        oldPath: "src/a.ts",
        status: RENAMED,
        oldContent: "x",
        newContent: "x",
        patchAvailable: false,
      }).changeClass,
    ).toBe(CODE_CHANGE_CLASSES.RENAMED_IDENTICAL);
  });

  it("normalizes Windows separators and path case when matching path classes", () => {
    expect(modified("Docs\\Guide.TS", "a", "b").changeClass).toBe(
      CODE_CHANGE_CLASSES.NON_EXECUTABLE,
    );
  });
});

describe("detectNewCapabilitySignals", () => {
  const manifest = (
    deps: Record<string, string>,
    dev: Record<string, string> = {},
  ) => JSON.stringify({ name: "x", dependencies: deps, devDependencies: dev });

  it("returns only added dependencies that match the signal list", () => {
    const result = detectNewCapabilitySignals(
      "package.json",
      manifest({ express: "^5.0.0", openai: "^4.0.0" }),
      manifest(
        {
          express: "^5.0.0",
          openai: "^4.0.0",
          "@anthropic-ai/sdk": "^0.30.0",
          lodash: "^4.0.0",
        },
        { bcrypt: "^5.0.0", "crypto-js": "^4.0.0" },
      ),
    );
    expect(result).toEqual(["@anthropic-ai/sdk", "bcrypt", "crypto-js"]);
  });

  it("does not report a signal dependency whose version merely changed", () => {
    expect(
      detectNewCapabilitySignals(
        "package.json",
        manifest({ openai: "^3.0.0" }),
        manifest({ openai: "^4.0.0" }),
      ),
    ).toEqual([]);
  });

  it("treats a null old manifest as everything being added", () => {
    expect(
      detectNewCapabilitySignals(
        "apps/api/package.json",
        null,
        manifest({ "@google/generative-ai": "^1.0.0", langchain: "^0.3.0" }),
      ),
    ).toEqual(["@google/generative-ai", "langchain"]);
  });

  it("matches scoped signal prefixes", () => {
    expect(
      detectNewCapabilitySignals(
        "package.json",
        manifest({}),
        manifest({ "@langchain/core": "^0.3.0" }),
      ),
    ).toEqual(["@langchain/core"]);
  });

  it("reports an unparsed manifest when package.json is not valid JSON", () => {
    expect(
      detectNewCapabilitySignals("package.json", manifest({}), "{broken"),
    ).toEqual([NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL]);
  });

  it("reports an unparsed manifest for any other changed manifest type", () => {
    expect(NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL).toBe(
      "UNPARSED_DEPENDENCY_MANIFEST",
    );
    for (const path of [
      "requirements.txt",
      "go.mod",
      "pom.xml",
      "Cargo.toml",
    ]) {
      expect(detectNewCapabilitySignals(path, "a", "b")).toEqual([
        NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL,
      ]);
    }
  });

  it("reports nothing for an unchanged non-JSON manifest", () => {
    expect(detectNewCapabilitySignals("go.mod", "a", "a")).toEqual([]);
  });
});
