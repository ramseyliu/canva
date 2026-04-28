import { createCadImportGroup } from "./types.js";

function normalizeString(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function normalizeFilename(filename) {
  return normalizeString(filename)
    .split(/[\\/]/)
    .at(-1)
    .trim()
    .toLowerCase();
}

function numbersClose(actual, expected, tolerance) {
  return Number.isFinite(actual)
    && Number.isFinite(expected)
    && Math.abs(actual - expected) <= tolerance;
}

function groupMatchesRule(group = {}, rule = {}) {
  if (Number.isFinite(rule.aciColor) && group.aciColor !== rule.aciColor) {
    return false;
  }
  if (typeof rule.layerName === "string" && normalizeString(group.layerName, "0") !== rule.layerName) {
    return false;
  }
  if (Number.isFinite(rule.entityCount) && group.entityCount !== rule.entityCount) {
    return false;
  }
  if (
    Number.isFinite(rule.totalLengthMeters)
    && !numbersClose(group.totalLengthMeters, rule.totalLengthMeters, rule.totalLengthToleranceMeters ?? 0.01)
  ) {
    return false;
  }
  return true;
}

function allGroupsUseLayer(groups = [], layerName) {
  return groups.every((group) => normalizeString(group.layerName, "0") === layerName);
}

function isSourceGroup(group = {}) {
  return !normalizeString(group.id).startsWith("cad-semantic-");
}

function matchRuleSetMatchesDraft(match = {}, draft = {}) {
  const groups = Array.isArray(draft.groups) ? draft.groups : [];
  const sourceGroups = groups.filter(isSourceGroup);
  const filename = normalizeFilename(draft.source?.filename);
  const filenames = Array.isArray(match.filenames) ? match.filenames : [];
  if (filenames.length > 0 && !filenames.map(normalizeFilename).includes(filename)) {
    return false;
  }
  if (typeof match.allGroupsLayerName === "string" && !allGroupsUseLayer(sourceGroups, match.allGroupsLayerName)) {
    return false;
  }
  const requiredGroups = Array.isArray(match.groups) ? match.groups : [];
  return requiredGroups.every((rule) => sourceGroups.some((group) => groupMatchesRule(group, rule)));
}

function profileMatchesDraft(profile = {}, draft = {}) {
  const alternatives = Array.isArray(profile.match?.anyOf) ? profile.match.anyOf : [profile.match].filter(Boolean);
  if (alternatives.length === 0) {
    return false;
  }
  return alternatives.some((match) => matchRuleSetMatchesDraft(match, draft));
}

function createPublicProfile(profile = {}) {
  return {
    id: normalizeString(profile.id),
    label: normalizeString(profile.label),
    defaults: structuredClone(profile.defaults || {}),
    roleHints: structuredClone(profile.roleHints || []),
  };
}

function applyRoleHints(groups = [], roleHints = []) {
  return groups.map((group) => {
    const hint = roleHints.find((candidate) => groupMatchesRule(group, candidate.match));
    if (!hint) {
      return group;
    }
    const roleWasAutomatic = group.userRole === "ignore" || group.userRole === group.suggestedRole;
    return createCadImportGroup({
      ...group,
      suggestedRole: hint.role,
      userRole: roleWasAutomatic ? hint.role : group.userRole,
    });
  });
}

const CAD_IMPORT_PROFILES = Object.freeze([
  {
    id: "layer-0-aci-role-profile",
    label: "Layer 0 ACI role profile",
    match: {
      allGroupsLayerName: "0",
      groups: [
        { layerName: "0", aciColor: 1, entityCount: 51, totalLengthMeters: 137.58, totalLengthToleranceMeters: 0.02 },
        { layerName: "0", aciColor: 2, entityCount: 27, totalLengthMeters: 74.08, totalLengthToleranceMeters: 0.02 },
      ],
    },
    defaults: {
      wallHeightMeters: 2.88,
      beamCollinearMergeGapMeters: 0.5,
      requiredOpeningAciColors: [2],
    },
    roleHints: [
      {
        match: { layerName: "0", aciColor: 1 },
        role: "beam",
        reason: "ACI 1 on layer 0 is treated as beam geometry for this import profile.",
      },
      {
        match: { layerName: "0", aciColor: 2 },
        role: "opening",
        reason: "ACI 2 on layer 0 is treated as opening geometry for this import profile.",
      },
    ],
  },
]);

export function resolveCadImportProfile(draft = {}) {
  const profile = CAD_IMPORT_PROFILES.find((candidate) => profileMatchesDraft(candidate, draft));
  return profile ? createPublicProfile(profile) : null;
}

export function applyCadImportProfileToDraft(draft = {}) {
  const profile = resolveCadImportProfile(draft);
  if (!profile) {
    return {
      ...draft,
      importProfile: null,
    };
  }
  return {
    ...draft,
    importProfile: profile,
    groups: applyRoleHints(draft.groups, profile.roleHints),
  };
}
