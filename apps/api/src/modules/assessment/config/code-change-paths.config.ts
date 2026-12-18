import {
  CODE_CHANGE_CLASSES,
  type CodeChangeClass,
} from "@lcsp/contracts/assessment-domain";

/**
 * Static path vocabulary for the change classifier. All patterns run against a
 * normalised path: forward slashes, lower case. Order of `PATH_CLASS_RULES` is
 * the precedence order (first match wins): infrastructure beats dependency
 * beats configuration beats non-executable.
 */
export interface PathClassRule {
  changeClass: CodeChangeClass;
  /** Matches the lower-cased basename. */
  basenamePatterns: readonly RegExp[];
  /** Directory segment names that put every file below them in the class. */
  directorySegments: readonly string[];
  /** Multi-segment directory prefixes such as `.github/workflows`. */
  directoryPaths: readonly string[];
}

export const INFRASTRUCTURE_PATH_RULE: PathClassRule = {
  changeClass: CODE_CHANGE_CLASSES.INFRASTRUCTURE,
  basenamePatterns: [
    /^dockerfile(?:[.-].*)?$/,
    /\.dockerfile$/,
    /^docker-compose.*$/,
    /\.tfvars?$/,
    /\.tf$/,
  ],
  directorySegments: ["k8s", "helm"],
  directoryPaths: [".github/workflows"],
};

export const DEPENDENCY_PATH_RULE: PathClassRule = {
  changeClass: CODE_CHANGE_CLASSES.DEPENDENCY,
  basenamePatterns: [
    /^package\.json$/,
    /^npm-shrinkwrap\.json$/,
    // Lockfiles are matched structurally so ordinary sources such as
    // `block.ts` or `clock.go` are not mistaken for them.
    /\.lockb?$/,
    /\.lock\.json$/,
    /-lock\.(?:json|ya?ml)$/,
    /^go\.(?:mod|sum)$/,
    /^requirements.*\.txt$/,
    /^pyproject\.toml$/,
    /^pipfile.*$/,
    /^pom\.xml$/,
    /^build\.gradle.*$/,
    /^cargo\..*$/,
    /^gemfile.*$/,
    /^composer\..*$/,
  ],
  directorySegments: [],
  directoryPaths: [],
};

export const CONFIGURATION_PATH_RULE: PathClassRule = {
  changeClass: CODE_CHANGE_CLASSES.CONFIGURATION,
  basenamePatterns: [
    /^\.env(?:\..*)?$/,
    /\.config\./,
    /feature[-_.]?flags?/,
    /^flags?\.(?:json|ya?ml|toml)$/,
    /\.(?:ya?ml|toml|ini)$/,
  ],
  directorySegments: ["config", "configs"],
  directoryPaths: [],
};

export const NON_EXECUTABLE_PATH_RULE: PathClassRule = {
  changeClass: CODE_CHANGE_CLASSES.NON_EXECUTABLE,
  basenamePatterns: [
    /\.(?:md|mdx|txt|rst)$/,
    /\.(?:spec|test)\.[^.]+$/,
    /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|svg)$/,
    /\.(?:woff2?|ttf|otf|eot)$/,
  ],
  directorySegments: ["docs", "__tests__", "tests"],
  directoryPaths: [],
};

/** Precedence order, strongest first. */
export const PATH_CLASS_RULES: readonly PathClassRule[] = [
  INFRASTRUCTURE_PATH_RULE,
  DEPENDENCY_PATH_RULE,
  CONFIGURATION_PATH_RULE,
  NON_EXECUTABLE_PATH_RULE,
];
