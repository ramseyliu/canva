export const CAD_GROUP_FILTER_VALUES = Object.freeze(["all", "wall", "beam", "opening", "ignore", "warnings"]);

export const CAD_GROUP_FILTER_LABELS = Object.freeze({
  all: "全部",
  wall: "墙",
  beam: "梁",
  opening: "开口",
  ignore: "忽略",
  warnings: "有警告",
});

function normalizeRole(role) {
  return CAD_GROUP_FILTER_VALUES.includes(role) && role !== "all" && role !== "warnings" ? role : "ignore";
}

function hasGroupWarning(group, warnings = []) {
  return warnings.some((warning) => warning?.groupId && warning.groupId === group?.id);
}

export function normalizeCadGroupFilter(value) {
  return CAD_GROUP_FILTER_VALUES.includes(value) ? value : "all";
}

export function getCadGroupFilterOptions(groups = [], warnings = []) {
  const normalizedGroups = Array.isArray(groups) ? groups : [];
  return CAD_GROUP_FILTER_VALUES.map((value) => ({
    value,
    label: CAD_GROUP_FILTER_LABELS[value],
    count: value === "all"
      ? normalizedGroups.length
      : value === "warnings"
        ? normalizedGroups.filter((group) => hasGroupWarning(group, warnings)).length
        : normalizedGroups.filter((group) => normalizeRole(group?.userRole) === value).length,
  }));
}

export function filterCadGroups(groups = [], filter = "all", warnings = []) {
  const normalizedFilter = normalizeCadGroupFilter(filter);
  const normalizedGroups = Array.isArray(groups) ? groups : [];

  if (normalizedFilter === "all") {
    return normalizedGroups;
  }
  if (normalizedFilter === "warnings") {
    return normalizedGroups.filter((group) => hasGroupWarning(group, warnings));
  }
  return normalizedGroups.filter((group) => normalizeRole(group?.userRole) === normalizedFilter);
}
