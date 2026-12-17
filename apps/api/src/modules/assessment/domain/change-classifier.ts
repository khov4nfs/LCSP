import {
  CODE_CHANGE_CLASSES,
  type CodeChangeClass,
} from "@lcsp/contracts/assessment-domain";
import ts from "typescript";
import {
  CONFIGURATION_PATH_RULE,
  DEPENDENCY_PATH_RULE,
  INFRASTRUCTURE_PATH_RULE,
  NON_EXECUTABLE_PATH_RULE,
  PATH_CLASS_RULES,
  type PathClassRule,
} from "../config/code-change-paths.config.js";
import {
  MANIFEST_DEPENDENCY_SECTIONS,
  NEW_CAPABILITY_SIGNAL_PACKAGES,
  NEW_CAPABILITY_SIGNAL_PREFIXES,
  NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL,
} from "../config/new-capability-signals.config.js";
import {
  CHANGE_CLASSIFICATION_REASONS,
  CLASSIFIABLE_FILE_STATUSES,
  type ClassifiableFile,
  type ClassifiedFile,
} from "../types/change-classifier.types.js";

export type {
  ClassifiableFile,
  ClassifiedFile,
} from "../types/change-classifier.types.js";

const TS_KINDS: Readonly<Record<string, ts.ScriptKind>> = {
  ".ts": ts.ScriptKind.TS,
  ".tsx": ts.ScriptKind.TSX,
  ".js": ts.ScriptKind.JS,
  ".jsx": ts.ScriptKind.JSX,
  ".mjs": ts.ScriptKind.JS,
  ".cjs": ts.ScriptKind.JS,
};

/** Digits beyond this many significant figures cannot survive a double round trip. */
const MAX_EXACT_JSON_DIGITS = 15;

type JsonReviver = (
  key: string,
  value: unknown,
  context?: { source?: string },
) => unknown;

const PATH_REASON_BY_CLASS: Readonly<Record<string, string>> = {
  [CODE_CHANGE_CLASSES.INFRASTRUCTURE]:
    CHANGE_CLASSIFICATION_REASONS.PATH_INFRASTRUCTURE,
  [CODE_CHANGE_CLASSES.DEPENDENCY]:
    CHANGE_CLASSIFICATION_REASONS.PATH_DEPENDENCY,
  [CODE_CHANGE_CLASSES.CONFIGURATION]:
    CHANGE_CLASSIFICATION_REASONS.PATH_CONFIGURATION,
  [CODE_CHANGE_CLASSES.NON_EXECUTABLE]:
    CHANGE_CLASSIFICATION_REASONS.PATH_NON_EXECUTABLE,
};

const STRONG_PATH_RULES: readonly PathClassRule[] = [
  INFRASTRUCTURE_PATH_RULE,
  DEPENDENCY_PATH_RULE,
  CONFIGURATION_PATH_RULE,
];

/**
 * Business purpose: Give every repository path one comparable spelling so path rules behave the same for any host.
 * Business rules:
 * - Separators become forward slashes and case is folded, so `Docs\Guide.TS` and `docs/guide.ts` are the same path.
 * Execution flow:
 * 1. Replace backslashes, then lower-case the path.
 * Failure cases:
 * - None: any string is accepted.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}

/**
 * Business purpose: Decide whether a path belongs to one static path class such as infrastructure or configuration.
 * Business rules:
 * - A file matches by its basename, by any ancestor directory name, or by a multi-segment directory prefix.
 * - Matching is purely structural on the configured vocabulary; file content is never consulted.
 * Execution flow:
 * 1. Split the normalized path into directories and basename.
 * 2. Test the basename patterns, then the directory names, then the directory prefixes.
 * Failure cases:
 * - None: a path that matches nothing simply returns false.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function pathMatchesRule(normalizedPath: string, rule: PathClassRule): boolean {
  const segments = normalizedPath.split("/");
  const basename = segments[segments.length - 1] ?? "";
  const directories = segments.slice(0, -1);
  if (rule.basenamePatterns.some((pattern) => pattern.test(basename))) {
    return true;
  }
  if (directories.some((segment) => rule.directorySegments.includes(segment))) {
    return true;
  }
  const directoryPrefix = `${directories.join("/")}/`;
  return rule.directoryPaths.some(
    (dir) =>
      directoryPrefix.startsWith(`${dir}/`) ||
      directoryPrefix.includes(`/${dir}/`),
  );
}

/**
 * Business purpose: Find the strongest static path class a file path falls into, if any.
 * Business rules:
 * - Rules are tried in precedence order (infrastructure, dependency, configuration, non-executable); the first match wins.
 * Execution flow:
 * 1. Normalize the path.
 * 2. Return the first path rule that matches, or null for an ordinary code path.
 * Failure cases:
 * - None: null means the path carries no special class.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function matchPathClass(path: string): PathClassRule | null {
  const normalized = normalizePath(path);
  return (
    PATH_CLASS_RULES.find((rule) => pathMatchesRule(normalized, rule)) ?? null
  );
}

/**
 * Business purpose: Read the lower-cased extension of a file so the right parser is chosen.
 * Business rules:
 * - Only the basename counts, and a name without a dot (for example `Makefile`) has no extension.
 * Execution flow:
 * 1. Take the basename of the path, then everything from its last dot.
 * Failure cases:
 * - None: a missing extension returns the empty string.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function fileExtension(fileName: string): string {
  const basename = fileName.replaceAll("\\", "/").split("/").pop() ?? "";
  const dot = basename.lastIndexOf(".");
  return dot < 0 ? "" : basename.slice(dot).toLowerCase();
}

/**
 * Business purpose: Refuse JSON numbers whose exact value a comparison could not prove, so two different big numbers are never called equal.
 * Business rules:
 * - A number with more than 15 significant digits, or negative zero, can collapse to the same double as a different number, so the document is not provably comparable.
 * - A runtime that does not expose the original number text rejects every number at or above the safe-integer limit.
 * Execution flow:
 * 1. Pass non-number values through unchanged.
 * 2. Count the significant digits of the original number text and throw when they exceed the exact range.
 * Failure cases:
 * - Throws an Error for an imprecise number; the caller turns it into "not comparable".
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function jsonNumberReviver(
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  if (typeof value !== "number") return value;
  if (Object.is(value, -0)) throw new Error("negative zero");
  const source = context?.source;
  if (source === undefined) {
    if (Math.abs(value) >= Number.MAX_SAFE_INTEGER) {
      throw new Error("number may have lost precision");
    }
    return value;
  }
  const mantissa = source.split(/[eE]/)[0] ?? "";
  const digits = mantissa.replace(/[-+.]/g, "").replace(/^0+/, "");
  if (digits.length > MAX_EXACT_JSON_DIGITS) {
    throw new Error("number may have lost precision");
  }
  return value;
}

/**
 * Business purpose: Turn a source text into a canonical form that is identical for any two texts that differ only in formatting, so a purely cosmetic edit can be recognised without re-investigating compliance decisions.
 * Business rules:
 * - Only TypeScript/JavaScript family files (parsed and re-printed without comments) and JSON (parsed and re-stringified with key order preserved) have a canonical form; every other language has none.
 * - A text with any parse diagnostic has no canonical form.
 * - Literals are re-emitted verbatim, so quote style, numeric spelling and escapes are never normalised away.
 * - A leading shebang is kept because it selects the interpreter.
 * Execution flow:
 * 1. Select the parser from the lower-cased file extension.
 * 2. JSON: parse with the precision guard, then stringify compactly.
 * 3. TS/JS: parse with the matching script kind, refuse parse diagnostics, print the tree without comments using LF newlines, and prefix the shebang.
 * Failure cases:
 * - Unsupported extension, malformed JSON, imprecise JSON number or a TS/JS syntax error returns null, which callers treat as "cannot prove equivalence".
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function normalize(fileName: string, text: string): string | null {
  const ext = fileExtension(fileName);
  if (ext === ".json") {
    try {
      return JSON.stringify(
        (JSON.parse as (text: string, reviver: JsonReviver) => unknown)(
          text,
          jsonNumberReviver,
        ),
      );
    } catch {
      return null;
    }
  }
  const kind = TS_KINDS[ext];
  if (kind === undefined) return null;
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    // Parent pointers make the printer re-emit literals verbatim from source;
    // without them quote style, numeric spelling and escapes are normalised,
    // which would hide non-formatting edits behind a "cosmetic" verdict.
    true,
    kind,
  );
  const parseDiagnostics = (
    sourceFile as unknown as { parseDiagnostics: readonly unknown[] }
  ).parseDiagnostics;
  if (parseDiagnostics.length > 0) return null;
  const printed = ts
    .createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
    .printFile(sourceFile);
  const shebang = text.startsWith("#!")
    ? `${text.split(/\r\n|\r|\n/, 1)[0]}\n`
    : "";
  return shebang + printed;
}

/**
 * Business purpose: Tell callers whether reading a file's old and new text could ever prove a formatting-only edit, so
 * provider reads are spent only where a cosmetic verdict is possible.
 * Business rules:
 * - Only the TypeScript/JavaScript family and JSON have a canonical form; every other language can never be cosmetic.
 * Execution flow:
 * 1. Check the lower-cased extension against the supported parsers.
 * Failure cases:
 * - None: an unsupported extension returns false.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
export function supportsCosmeticComparison(fileName: string): boolean {
  const ext = fileExtension(fileName);
  return ext === ".json" || TS_KINDS[ext] !== undefined;
}

/**
 * Business purpose: Decide whether a code edit is provably formatting-only, so existing compliance decisions can be reused instead of re-run.
 * Business rules:
 * - True only when both versions parse cleanly in a supported language and normalise to byte-equal output.
 * - Quote-style changes, identifier renames, import reordering and JSON key reordering are not cosmetic.
 * - Unsupported languages are never cosmetic: "unknown" is never treated as "equal".
 * Execution flow:
 * 1. Normalise the old and new text for the file's language.
 * 2. Return true only if both normalisations exist and are identical.
 * Failure cases:
 * - Nothing is thrown; any inability to parse or normalise yields false.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
export function isCosmeticOnly(
  fileName: string,
  oldContent: string,
  newContent: string,
): boolean {
  const before = normalize(fileName, oldContent);
  const after = normalize(fileName, newContent);
  return before !== null && after !== null && before === after;
}

/**
 * Business purpose: Assemble one classification result for a changed file.
 * Business rules:
 * - The result carries the file's own path, one change class and the reason codes that justify it.
 * Execution flow:
 * 1. Return the three values as a classified file.
 * Failure cases:
 * - None: the caller has already decided the class.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function result(
  path: string,
  changeClass: CodeChangeClass,
  reasons: string[],
): ClassifiedFile {
  return { path, changeClass, reasons };
}

/**
 * Business purpose: Classify a code file whose path carries no stronger class, deciding whether the edit can change behaviour.
 * Business rules:
 * - Added and removed code files are always SOURCE.
 * - A rename with byte-identical content is RENAMED_IDENTICAL; a rename with any edit, even a cosmetic one, is SOURCE.
 * - A modification needs a patch and both contents; it is COSMETIC only when provably AST-equal, otherwise SOURCE.
 * - Missing evidence is UNKNOWN, which the planner treats as SOURCE.
 * Execution flow:
 * 1. Branch on the file status.
 * 2. For renames compare the two byte strings; for modifications require the patch and both contents and run the AST check.
 * Failure cases:
 * - Missing patch or content returns UNKNOWN; nothing is thrown.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function classifyCodeFile(file: ClassifiableFile): ClassifiedFile {
  switch (file.status) {
    case CLASSIFIABLE_FILE_STATUSES.ADDED:
      return result(file.path, CODE_CHANGE_CLASSES.SOURCE, [
        CHANGE_CLASSIFICATION_REASONS.FILE_ADDED,
      ]);
    case CLASSIFIABLE_FILE_STATUSES.REMOVED:
      return result(file.path, CODE_CHANGE_CLASSES.SOURCE, [
        CHANGE_CLASSIFICATION_REASONS.FILE_REMOVED,
      ]);
    case CLASSIFIABLE_FILE_STATUSES.RENAMED: {
      if (file.oldContent === undefined || file.newContent === undefined) {
        return result(file.path, CODE_CHANGE_CLASSES.UNKNOWN, [
          CHANGE_CLASSIFICATION_REASONS.RENAMED_CONTENT_UNAVAILABLE,
        ]);
      }
      return file.oldContent === file.newContent
        ? result(file.path, CODE_CHANGE_CLASSES.RENAMED_IDENTICAL, [
            CHANGE_CLASSIFICATION_REASONS.RENAMED_IDENTICAL_BYTES,
          ])
        : result(file.path, CODE_CHANGE_CLASSES.SOURCE, [
            CHANGE_CLASSIFICATION_REASONS.RENAMED_WITH_EDITS,
          ]);
    }
    case CLASSIFIABLE_FILE_STATUSES.MODIFIED: {
      if (!file.patchAvailable) {
        return result(file.path, CODE_CHANGE_CLASSES.UNKNOWN, [
          CHANGE_CLASSIFICATION_REASONS.PATCH_UNAVAILABLE,
        ]);
      }
      if (file.oldContent === undefined || file.newContent === undefined) {
        return result(file.path, CODE_CHANGE_CLASSES.UNKNOWN, [
          CHANGE_CLASSIFICATION_REASONS.CONTENT_UNAVAILABLE,
        ]);
      }
      return isCosmeticOnly(file.path, file.oldContent, file.newContent)
        ? result(file.path, CODE_CHANGE_CLASSES.COSMETIC, [
            CHANGE_CLASSIFICATION_REASONS.AST_EQUIVALENT,
          ])
        : result(file.path, CODE_CHANGE_CLASSES.SOURCE, [
            CHANGE_CLASSIFICATION_REASONS.BEHAVIOURAL_CHANGE,
          ]);
    }
    default:
      return result(file.path, CODE_CHANGE_CLASSES.UNKNOWN, [
        CHANGE_CLASSIFICATION_REASONS.CONTENT_UNAVAILABLE,
      ]);
  }
}

/**
 * Business purpose: Assign one change class to each changed file so the reassessment planner knows which compliance decisions a code change can invalidate.
 * Business rules:
 * - Path class decides first, with precedence infrastructure > dependency > configuration > non-executable, and is never downgraded by a cosmetic result (a reformatted Dockerfile stays INFRASTRUCTURE).
 * - On a rename the stronger of the new and old path classes applies, and code is never hidden behind a docs path: NON_EXECUTABLE needs every involved path to be non-executable.
 * - Otherwise the code-file rules apply by file status.
 * Execution flow:
 * 1. Match the new path, and the old path for renames, against the static path rules.
 * 2. Return the strongest infrastructure, dependency or configuration class, or NON_EXECUTABLE when every involved path is non-executable.
 * 3. Otherwise classify as a code file.
 * Failure cases:
 * - Nothing is thrown; missing evidence degrades to UNKNOWN, which the planner treats as SOURCE.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
export function classifyChangedFile(file: ClassifiableFile): ClassifiedFile {
  const paths =
    file.status === CLASSIFIABLE_FILE_STATUSES.RENAMED && file.oldPath
      ? [file.path, file.oldPath]
      : [file.path];
  const matches = paths.map(matchPathClass);

  for (const rule of STRONG_PATH_RULES) {
    if (matches.includes(rule)) {
      return result(file.path, rule.changeClass, [
        PATH_REASON_BY_CLASS[rule.changeClass]!,
      ]);
    }
  }
  if (matches.every((match) => match === NON_EXECUTABLE_PATH_RULE)) {
    return result(file.path, CODE_CHANGE_CLASSES.NON_EXECUTABLE, [
      CHANGE_CLASSIFICATION_REASONS.PATH_NON_EXECUTABLE,
    ]);
  }
  return classifyCodeFile(file);
}

/**
 * Business purpose: Recognise a dependency name that suggests a newly adopted AI, cryptography or similar capability.
 * Business rules:
 * - A name matches when it is in the static package list or starts with a configured family prefix.
 * Execution flow:
 * 1. Test the exact list, then the prefixes.
 * Failure cases:
 * - None: an unlisted name returns false.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function isCapabilitySignal(packageName: string): boolean {
  return (
    NEW_CAPABILITY_SIGNAL_PACKAGES.includes(packageName) ||
    NEW_CAPABILITY_SIGNAL_PREFIXES.some((prefix) =>
      packageName.startsWith(prefix),
    )
  );
}

/**
 * Business purpose: List every dependency name a `package.json` declares so two manifest versions can be compared.
 * Business rules:
 * - Runtime, development, peer and optional dependency sections all count as declared dependencies.
 * - A document that is not a JSON object cannot be interpreted and yields null rather than an empty list.
 * Execution flow:
 * 1. Parse the text and require a JSON object.
 * 2. Union the keys of every configured dependency section.
 * Failure cases:
 * - Invalid JSON or a non-object root returns null.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function manifestDependencyNames(manifestText: string): Set<string> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const names = new Set<string>();
  for (const section of MANIFEST_DEPENDENCY_SECTIONS) {
    const entries = (parsed as Record<string, unknown>)[section];
    if (typeof entries === "object" && entries !== null) {
      for (const name of Object.keys(entries)) names.add(name);
    }
  }
  return names;
}

/**
 * Business purpose: Flag newly adopted AI, cryptography or similar libraries so a reviewer sees that a dependency change may widen compliance scope.
 * Business rules:
 * - Advisory only: a signal never narrows the set of impacted rules.
 * - Only dependencies added by the change count; a version bump is not a new capability.
 * - Only `package.json` is parsed; any other changed manifest type is reported as unparsed instead of silently ignored.
 * Execution flow:
 * 1. For a manifest other than `package.json`, return the unparsed marker when the text changed, otherwise nothing.
 * 2. Parse the new manifest and the old one when present (a missing old manifest means everything is added).
 * 3. Keep names present only in the new manifest that match the static signal list, sorted.
 * Failure cases:
 * - An unparsable `package.json`, new or old, returns the unparsed marker instead of throwing.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
export function detectNewCapabilitySignals(
  manifestPath: string,
  oldContent: string | null,
  newContent: string,
): string[] {
  const basename = manifestPath.replaceAll("\\", "/").split("/").pop() ?? "";
  if (basename.toLowerCase() !== "package.json") {
    return oldContent === newContent
      ? []
      : [NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL];
  }
  const after = manifestDependencyNames(newContent);
  const before =
    oldContent === null
      ? new Set<string>()
      : manifestDependencyNames(oldContent);
  if (after === null || before === null) {
    return [NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL];
  }
  return [...after]
    .filter((name) => !before.has(name) && isCapabilitySignal(name))
    .sort();
}
