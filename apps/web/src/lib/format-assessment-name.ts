import {
  parseAzureDevOpsRepositoryUrl,
  parseBitbucketRepositoryUrl,
  parseGitHubRepositoryUrl,
  parseGitLabRepositoryUrl,
} from "@lcsp/contracts/github-integration";

/**
 * Business purpose: Display a concise repository slug (owner/repo) when an assessment name was stored as a full Git repository URL.
 * Business rules:
 * - Supported Git provider URLs (GitHub, GitLab, Bitbucket, Azure DevOps) resolve through canonical shared URL parsers rather than ad hoc string splitting.
 * - Non-URL assessment names are returned trimmed as-is so custom names never lose information.
 * Execution flow:
 * 1. Trim the raw assessment name.
 * 2. Return early when the trimmed string is empty.
 * 3. Try each canonical Git URL parser in order and return its repositoryFullName, or fall back to the trimmed input.
 * Failure cases:
 * - Unrecognized or non-URL strings fall back safely to the trimmed input without throwing.
 * Side effects:
 * - Pure formatting helper; no persistence, network access, or state mutation.
 */
export function formatAssessmentDisplayName(name: string): string {
  // Why: Legacy or URL-seeded assessments store the full https://github.com/owner/repo URL in name;
  // normalize at display time so headers, breadcrumbs, and sidebars show only owner/repo.
  const trimmed = name.trim();
  if (!trimmed) return "";
  return (
    parseGitHubRepositoryUrl(trimmed)?.repositoryFullName ??
    parseGitLabRepositoryUrl(trimmed)?.repositoryFullName ??
    parseBitbucketRepositoryUrl(trimmed)?.repositoryFullName ??
    parseAzureDevOpsRepositoryUrl(trimmed)?.repositoryFullName ??
    trimmed
  );
}
