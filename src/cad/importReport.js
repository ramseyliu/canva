import { createCadImportIssue, createCadImportReport } from "./types.js";

function normalizeIssue(issue = {}) {
  return createCadImportIssue(issue);
}

function issueSortKey(issue = {}) {
  return [
    issue.severity === "error" ? "0" : "1",
    issue.groupId || "",
    issue.code || "",
    issue.message || "",
  ].join("\u0000");
}

export function mergeCadImportIssues(...issueLists) {
  const merged = [];
  const seen = new Set();

  for (const issueList of issueLists) {
    for (const issue of Array.isArray(issueList) ? issueList : []) {
      const normalized = normalizeIssue(issue);
      const key = `${normalized.severity}\u0000${normalized.groupId || ""}\u0000${normalized.code}\u0000${normalized.message}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(normalized);
    }
  }

  return merged.sort((left, right) => issueSortKey(left).localeCompare(issueSortKey(right)));
}

export function buildCadImportReport({ errors = [], warnings = [], validation = null } = {}) {
  return createCadImportReport({
    errors: mergeCadImportIssues(errors, validation?.errors),
    warnings: mergeCadImportIssues(warnings, validation?.warnings),
  });
}
