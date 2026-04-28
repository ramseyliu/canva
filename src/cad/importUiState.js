import { createCadImportSessionFromFile, finalizeCadImportDraft } from "./importWorkflow.js";
import { canUseCadGeometryOnlyFallback, validateCadImportCommitInput } from "./commitValidation.js";
import { filterCadGroups, getCadGroupFilterOptions, normalizeCadGroupFilter } from "./groupFilter.js";
import { mergeCadImportIssues } from "./importReport.js";
import { createDefaultCadPreviewTransform, drawCadPreview } from "./previewCanvas.js";

const CAD_IMPORT_STEP_UPLOAD = "upload";
const CAD_IMPORT_STEP_CLASSIFY = "classify";

const CAD_IMPORT_ROLE_OPTIONS = Object.freeze([
  { value: "wall", label: "墙" },
  { value: "beam", label: "梁" },
  { value: "opening", label: "开口" },
  { value: "ignore", label: "忽略" },
]);

const CAD_IMPORT_GUIDANCE_BY_CODE = Object.freeze({
  cad_invalid_extension: "仅支持 .dxf 文件。请选择 DXF 文件后重试。",
  cad_missing_insunits: "DXF 缺少 $INSUNITS。请将单位设置为 4(mm) 或 5(cm) 后重新导出。",
  cad_unsupported_insunits: "DXF 的 $INSUNITS 仅支持 4(mm) 或 5(cm)。请调整单位后重新导出。",
  cad_empty_modelspace_geometry: "ModelSpace 中没有可提取的 LINE / LWPOLYLINE / POLYLINE / ARC。",
});

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatValidationGuidance(validation) {
  const primaryError = Array.isArray(validation?.errors) ? validation.errors[0] : null;
  if (!primaryError) {
    return "选择一个 .dxf 文件后，系统会立即完成基础校验并进入下一步。";
  }
  return CAD_IMPORT_GUIDANCE_BY_CODE[primaryError.code] || primaryError.message || "文件未通过基础校验，请修正后重试。";
}

function createErrorFromCadIssue(issue, fallbackMessage) {
  const error = new Error(issue?.message || fallbackMessage);
  if (issue?.code) {
    error.code = issue.code;
  }
  return error;
}

function formatCadIssueMessage(issue = {}) {
  if (issue.code === "cad_required_openings_unattached") {
    const groupLabel = issue.groupId ? ` ${issue.groupId}` : "";
    return `必需开口分组${groupLabel} 无法绑定到墙体。请调整墙/开口角色或源几何后再导入。`;
  }
  if (issue.code === "cad_opening_unattached_skipped") {
    const count = String(issue.message || "").match(/\b(\d+)\b/)?.[1] || "";
    return `${count ? `${count} 个 ` : ""}CAD 开口线无法绑定到墙体，已跳过。`;
  }
  return issue.message || "CAD 导入检查未通过。";
}

function formatSourceSummary(source) {
  return {
    filename: typeof source?.filename === "string" && source.filename ? source.filename : "未命名文件",
    fileSize: Number.isFinite(source?.fileSize) ? `${source.fileSize} B` : "未知",
    insunits: Number.isFinite(source?.insunits) ? String(source.insunits) : "未提供",
    acadVersion: typeof source?.acadVersion === "string" && source.acadVersion ? source.acadVersion : "未提供",
  };
}

function createInitialUiState() {
  return {
    isOpen: false,
    busy: false,
    step: CAD_IMPORT_STEP_UPLOAD,
    filter: "all",
    previewTransform: createDefaultCadPreviewTransform(),
    activePreviewGroupId: null,
    result: null,
    error: null,
    geometryOnlyFallback: null,
  };
}

export function createCadImportUiController({
  fileInput,
  modal,
  getCadImportSession,
  setCadImportSession,
  clearCadImportSession,
  createToast,
  setStatus,
  ensureWorkspaceVisible,
  onConfirmImport,
} = {}) {
  const stepLabel = modal.querySelector("#cad-import-step-label");
  const body = modal.querySelector("#cad-import-body");
  const actions = modal.querySelector("#cad-import-actions");
  const closeButton = modal.querySelector("#cad-import-close-btn");

  let uiState = createInitialUiState();

  function currentDraftSessionResult() {
    const session = typeof getCadImportSession === "function" ? getCadImportSession() : null;
    if (!session?.draft?.validation?.passed) {
      return null;
    }
    return {
      source: session.draft.source,
      validation: session.draft.validation,
      draft: session.draft,
      report: session.normalizedCommitInput?.report || { errors: [], warnings: [] },
      parserSource: null,
      session,
    };
  }

  function openModal() {
    modal.classList.remove("hidden");
    uiState = {
      ...uiState,
      isOpen: true,
      error: null,
      geometryOnlyFallback: null,
    };
    render();
  }

  function closeModal() {
    modal.classList.add("hidden");
    uiState = {
      ...uiState,
      isOpen: false,
      busy: false,
      error: null,
      geometryOnlyFallback: null,
    };
    render();
  }

  function beginUpload() {
    fileInput.value = "";
    fileInput.click();
  }

  function renderUploadStep() {
    const validation = uiState.result?.validation || null;
    const fileSummary = uiState.result?.draft?.source || null;
    const guidance = uiState.error?.message
      || formatValidationGuidance(validation);
    const errorItems = Array.isArray(validation?.errors) ? validation.errors : [];
    const reportWarnings = Array.isArray(uiState.result?.report?.warnings) ? uiState.result.report.warnings : [];

    stepLabel.textContent = "步骤 1 · 上传 DXF";
    body.innerHTML = `
      <div class="cad-import-copy">
        从本地选择一个 DXF 文件。当前阶段会执行格式、$INSUNITS 和 ModelSpace 基础校验。
      </div>
      <div class="cad-import-panel ${errorItems.length ? "is-error" : ""}">
        <div class="cad-import-panel-title">${errorItems.length ? "上传未通过" : "准备上传"}</div>
        <div class="cad-import-guidance">${escapeHtml(guidance)}</div>
      </div>
      ${fileSummary ? `
        <div class="cad-import-meta">
          ${Object.entries(formatSourceSummary(fileSummary)).map(([label, value]) => `
            <div class="cad-import-meta-item">
              <div class="cad-import-meta-label">${escapeHtml(label)}</div>
              <div class="cad-import-meta-value">${escapeHtml(value)}</div>
            </div>
          `).join("")}
        </div>
      ` : ""}
      ${errorItems.length ? `
        <div class="cad-import-list" id="cad-import-error-list">
          ${errorItems.map((issue) => `
            <div class="cad-import-list-item">
              <div class="cad-import-list-badge">错误</div>
              <div class="cad-import-list-text">${escapeHtml(issue.message)}</div>
            </div>
          `).join("")}
        </div>
      ` : ""}
      ${reportWarnings.length ? `
        <div class="cad-import-list">
          ${reportWarnings.map((issue) => `
            <div class="cad-import-list-item">
              <div class="cad-import-list-badge">警告</div>
              <div class="cad-import-list-text">${escapeHtml(issue.message)}</div>
            </div>
          `).join("")}
        </div>
      ` : ""}
    `;
    actions.innerHTML = `
      <button class="welcome-button" id="cad-import-select-btn" ${uiState.busy ? "disabled" : ""}>${uiState.busy ? "正在解析…" : "选择 DXF 文件"}</button>
      <button class="overlay-button" id="cad-import-cancel-btn" ${uiState.busy ? "disabled" : ""}>取消</button>
    `;
    actions.querySelector("#cad-import-select-btn").addEventListener("click", beginUpload);
    actions.querySelector("#cad-import-cancel-btn").addEventListener("click", closeModal);
  }

  function getActiveResult() {
    const result = uiState.result || currentDraftSessionResult();
    return result;
  }

  function updateRuntimeDraft(nextDraft) {
    const currentSession = typeof getCadImportSession === "function" ? getCadImportSession() : null;
    if (!currentSession) {
      return null;
    }
    const nextSession = {
      ...currentSession,
      draft: nextDraft,
    };
    setCadImportSession?.(nextSession, "cad:import");
    return nextSession;
  }

  function updateGroupRole(groupId, role, { restoreGroupListScrollTop = null } = {}) {
    const result = getActiveResult();
    if (!result?.draft?.groups) {
      return;
    }
    const nextGroups = result.draft.groups.map((group) => (
      group.id === groupId ? { ...group, userRole: role } : group
    ));
    const nextDraft = {
      ...result.draft,
      groups: nextGroups,
    };
    const nextSession = updateRuntimeDraft(nextDraft) || {
      ...result.session,
      draft: nextDraft,
    };
    uiState = {
      ...uiState,
      result: {
        ...result,
        draft: nextDraft,
        session: nextSession,
      },
    };
    render();
    if (Number.isFinite(restoreGroupListScrollTop)) {
      const groupList = body.querySelector("#cad-group-list");
      if (groupList) {
        groupList.scrollTop = restoreGroupListScrollTop;
      }
    }
  }

  function getGroupWarningCount(group, warnings) {
    return warnings.filter((warning) => warning?.groupId && warning.groupId === group.id).length;
  }

  function getVisiblePreviewGroups(warningsOverride = null) {
    const result = getActiveResult();
    const groups = Array.isArray(result?.draft?.groups) ? result.draft.groups : [];
    const warnings = Array.isArray(warningsOverride)
      ? warningsOverride
      : Array.isArray(result?.report?.warnings) ? result.report.warnings : [];
    return filterCadGroups(groups, normalizeCadGroupFilter(uiState.filter), warnings);
  }

  function drawCurrentPreview({ warnings = null } = {}) {
    drawCadPreview(body.querySelector("#cad-preview-canvas"), getVisiblePreviewGroups(warnings), {
      transform: uiState.previewTransform,
      activeGroupId: uiState.activePreviewGroupId,
      onTransformChange(nextTransform) {
        uiState = {
          ...uiState,
          previewTransform: nextTransform,
        };
      },
    });
  }

  function setActivePreviewGroupId(groupId) {
    const nextGroupId = typeof groupId === "string" && groupId ? groupId : null;
    if (uiState.activePreviewGroupId === nextGroupId) {
      return;
    }
    uiState = {
      ...uiState,
      activePreviewGroupId: nextGroupId,
    };
    body.querySelectorAll(".cad-group-row").forEach((row) => {
      row.classList.toggle("is-preview-active", row.dataset.cadGroupId === nextGroupId);
    });
    drawCurrentPreview();
  }

  function formatLengthMeters(value) {
    return Number.isFinite(value) ? `${value.toFixed(2)} m` : "0.00 m";
  }

  function buildCommitInputForActiveDraft() {
    const result = getActiveResult();
    if (!result?.draft?.validation?.passed) {
      return null;
    }
    return finalizeCadImportDraft(result.draft);
  }

  function hasImportableGeometry(commitInput) {
    return Boolean(
      commitInput
      && (
        commitInput.walls.length > 0
        || commitInput.beams.length > 0
        || commitInput.openings.length > 0
      )
      && commitInput.report.errors.length === 0
    );
  }

  function updateActiveResultWithCommitInput(commitInput) {
    const result = getActiveResult();
    if (!result) {
      return;
    }
    const nextSession = {
      ...(result.session || {}),
      status: "commit-ready",
      draft: result.draft,
      normalizedCommitInput: commitInput,
    };
    uiState = {
      ...uiState,
      result: {
        ...result,
        report: commitInput.report,
        normalizedCommitInput: commitInput,
        session: nextSession,
      },
    };
    setCadImportSession?.(nextSession, "cad:import");
  }

  async function commitImport(commitInput, { geometryOnly = false } = {}) {
    uiState = {
      ...uiState,
      busy: true,
      error: null,
      geometryOnlyFallback: null,
    };
    render();

    try {
      const commitPayload = geometryOnly
        ? { ...commitInput, importMode: "geometry-only" }
        : commitInput;
      updateActiveResultWithCommitInput(commitPayload);
      const summary = await onConfirmImport({ commitInput: commitPayload, result: getActiveResult() });
      uiState = createInitialUiState();
      modal.classList.add("hidden");
      setStatus?.(`已导入 DXF：${summary?.wallCount ?? commitInput.walls.length} 墙 / ${summary?.beamCount ?? commitInput.beams.length} 梁 / ${summary?.openingCount ?? commitInput.openings.length} 开口`);
      createToast?.(geometryOnly ? "DXF 几何已导入，请手动画地板区" : "DXF 已导入到当前方案");
    } catch (error) {
      uiState = {
        ...uiState,
        busy: false,
        error: error instanceof Error ? error : new Error("DXF 确认导入失败，请重试。"),
        geometryOnlyFallback: null,
      };
      render();
      createToast?.("DXF 确认导入失败，请重试");
    }
  }

  async function confirmImport() {
    const commitInput = buildCommitInputForActiveDraft();
    if (!hasImportableGeometry(commitInput) || typeof onConfirmImport !== "function") {
      createToast?.("没有可导入的 CAD 几何");
      return;
    }

    const commitValidation = validateCadImportCommitInput(commitInput);
    if (!commitValidation.passed) {
      const geometryOnlyFallback = canUseCadGeometryOnlyFallback(commitValidation)
        ? { commitInput, validation: commitValidation }
        : null;
      uiState = {
        ...uiState,
        busy: false,
        error: createErrorFromCadIssue(commitValidation.errors[0], "DXF 确认导入失败，请检查 CAD 墙体。"),
        geometryOnlyFallback,
      };
      render();
      createToast?.(geometryOnlyFallback ? "DXF 墙体未形成可用房间，可选择仅导入几何" : "DXF 确认导入失败，请检查 CAD 墙体");
      return;
    }

    await commitImport(commitInput);
  }

  async function confirmGeometryOnlyImport() {
    const fallbackCommitInput = uiState.geometryOnlyFallback?.commitInput || buildCommitInputForActiveDraft();
    if (!hasImportableGeometry(fallbackCommitInput) || typeof onConfirmImport !== "function") {
      createToast?.("没有可导入的 CAD 几何");
      return;
    }

    const commitValidation = validateCadImportCommitInput(fallbackCommitInput);
    if (commitValidation.passed || !canUseCadGeometryOnlyFallback(commitValidation)) {
      uiState = {
        ...uiState,
        busy: false,
        error: createErrorFromCadIssue(commitValidation.errors[0], "当前错误不支持仅导入几何。"),
        geometryOnlyFallback: null,
      };
      render();
      createToast?.("当前错误不支持仅导入几何");
      return;
    }

    await commitImport(fallbackCommitInput, { geometryOnly: true });
  }

  function renderClassificationStep() {
    const result = getActiveResult();
    const source = formatSourceSummary(result?.draft?.source || {});
    const groups = Array.isArray(result?.draft?.groups) ? result.draft.groups : [];
    const resultErrors = Array.isArray(result?.report?.errors) ? result.report.errors : [];
    const resultWarnings = Array.isArray(result?.report?.warnings) ? result.report.warnings : [];
    const validationErrors = Array.isArray(result?.validation?.errors) ? result.validation.errors : [];
    const fallbackErrors = Array.isArray(uiState.geometryOnlyFallback?.validation?.errors)
      ? uiState.geometryOnlyFallback.validation.errors
      : [];
    let commitInput = null;
    try {
      commitInput = buildCommitInputForActiveDraft();
    } catch {
      commitInput = null;
    }
    const commitReportErrors = Array.isArray(commitInput?.report?.errors) ? commitInput.report.errors : [];
    const commitReportWarnings = Array.isArray(commitInput?.report?.warnings) ? commitInput.report.warnings : [];
    const warnings = mergeCadImportIssues(resultWarnings, commitReportWarnings);
    const errors = mergeCadImportIssues(validationErrors, resultErrors, commitReportErrors, fallbackErrors);
    const filter = normalizeCadGroupFilter(uiState.filter);
    const visibleGroups = filterCadGroups(groups, filter, warnings);
    if (uiState.activePreviewGroupId && !visibleGroups.some((group) => group.id === uiState.activePreviewGroupId)) {
      uiState = {
        ...uiState,
        activePreviewGroupId: null,
      };
    }
    const filterOptions = getCadGroupFilterOptions(groups, warnings);
    const parserSource = result?.parserSource || "local";
    const warningCount = warnings.length;
    const confirmErrorMessage = uiState.error?.message || "";
    const showGeometryOnlyFallback = Boolean(uiState.geometryOnlyFallback && commitReportErrors.length === 0);
    const hasGeneratedGeometry = Boolean(
      commitInput
      && (
        commitInput.walls.length > 0
        || commitInput.beams.length > 0
        || commitInput.openings.length > 0
      ),
    );
    const canConfirm = hasImportableGeometry(commitInput) && typeof onConfirmImport === "function";
    const confirmDisabledMessage = !canConfirm && !uiState.busy && typeof onConfirmImport === "function" && !confirmErrorMessage
      ? errors.length
        ? "请先处理下方 CAD 错误，再确认导入。"
        : !hasGeneratedGeometry
          ? "当前角色没有生成可导入的墙、梁或开口。请调整分组角色或源几何。"
          : ""
      : "";

    stepLabel.textContent = "步骤 2 · 分组分类";
    body.innerHTML = `
      <div class="cad-import-panel is-success">
        <div class="cad-import-panel-title">基础校验已通过</div>
        <div class="cad-import-placeholder">
          按图层和 ACI 颜色分组。为每组选择语义角色，确认后会写入当前方案并支持一步撤销。
        </div>
      </div>
      ${confirmErrorMessage ? `
        <div class="cad-import-panel is-error">
          <div class="cad-import-panel-title">确认导入未通过</div>
          <div class="cad-import-guidance">${escapeHtml(confirmErrorMessage)}</div>
          ${showGeometryOnlyFallback ? `
            <div class="cad-import-placeholder">
              如果 CAD 墙线/开口需要保留，可仅导入墙、梁、开口几何；不会自动生成地板区，导入后请手动画地板区。
            </div>
          ` : ""}
        </div>
      ` : ""}
      ${confirmDisabledMessage ? `
        <div class="cad-import-panel ${errors.length ? "is-error" : ""}">
          <div class="cad-import-panel-title">确认导入不可用</div>
          <div class="cad-import-guidance">${escapeHtml(confirmDisabledMessage)}</div>
        </div>
      ` : ""}
      <div class="cad-classification-shell">
        <section class="cad-preview-panel">
          <div class="cad-preview-header">
            <div class="cad-preview-title-row">
              <div>
                <div class="cad-import-panel-title">只读预览</div>
                <div class="cad-import-placeholder">滚轮缩放，拖动画布平移；按当前筛选和角色颜色绘制。</div>
              </div>
              <button class="cad-preview-reset-button" id="cad-preview-fit-btn" type="button">适配视图</button>
            </div>
            <div class="cad-preview-legend">
              ${CAD_IMPORT_ROLE_OPTIONS.map((role) => `
                <span class="cad-preview-legend-item"><span class="cad-preview-legend-dot is-${role.value}"></span>${role.label}</span>
              `).join("")}
            </div>
          </div>
          <canvas id="cad-preview-canvas" class="cad-preview-canvas" aria-label="CAD 分组预览"></canvas>
          ${errors.length || warningCount ? `
            <section class="cad-diagnostics-panel ${errors.length ? "has-errors" : ""}" id="cad-classification-diagnostics" aria-label="CAD 导入诊断">
              <div class="cad-diagnostics-header">
                <div class="cad-import-panel-title">诊断</div>
                <div class="cad-diagnostics-counts">
                  ${errors.length ? `<span class="cad-diagnostics-count is-error">${errors.length} 错误</span>` : ""}
                  ${warningCount ? `<span class="cad-diagnostics-count">${warningCount} 警告</span>` : ""}
                </div>
              </div>
              <div class="cad-import-list cad-diagnostics-list">
                ${errors.map((issue) => `
                  <div class="cad-import-list-item">
                    <div class="cad-import-list-badge">错误</div>
                    <div class="cad-import-list-text">${escapeHtml(formatCadIssueMessage(issue))}</div>
                  </div>
                `).join("")}
                ${warnings.map((issue) => `
                  <div class="cad-import-list-item">
                    <div class="cad-import-list-badge">警告</div>
                    <div class="cad-import-list-text">${escapeHtml(formatCadIssueMessage(issue))}</div>
                  </div>
                `).join("")}
              </div>
            </section>
          ` : ""}
        </section>
        <section class="cad-groups-panel">
          <div class="cad-group-filter-bar" aria-label="CAD 分组筛选">
            ${filterOptions.map((option) => `
              <button class="cad-filter-button ${option.value === filter ? "is-active" : ""}" data-cad-filter="${option.value}">
                ${escapeHtml(option.label)} <span>${option.count}</span>
              </button>
            `).join("")}
          </div>
          <div class="cad-import-meta compact">
            <div class="cad-import-meta-item">
              <div class="cad-import-meta-label">filename</div>
              <div class="cad-import-meta-value">${escapeHtml(source.filename)}</div>
            </div>
            <div class="cad-import-meta-item">
              <div class="cad-import-meta-label">parserSource</div>
              <div class="cad-import-meta-value">${escapeHtml(parserSource)}</div>
            </div>
            <div class="cad-import-meta-item">
              <div class="cad-import-meta-label">groups</div>
              <div class="cad-import-meta-value">${groups.length}</div>
            </div>
            <div class="cad-import-meta-item">
              <div class="cad-import-meta-label">warnings</div>
              <div class="cad-import-meta-value">${warningCount}</div>
            </div>
          </div>
          <div class="cad-group-list" id="cad-group-list">
            ${visibleGroups.length ? visibleGroups.map((group) => {
              const warningBadgeCount = getGroupWarningCount(group, warnings);
              const isActive = group.id === uiState.activePreviewGroupId;
              return `
                <article class="cad-group-row ${isActive ? "is-preview-active" : ""}" data-cad-group-id="${escapeHtml(group.id)}" tabindex="0">
                  <div class="cad-group-swatch" style="background:${escapeHtml(group.colorHex || "#6a6860")}"></div>
                  <div class="cad-group-main">
                    <div class="cad-group-title">
                      <span>${escapeHtml(group.layerName || "0")}</span>
                      ${warningBadgeCount ? `<span class="cad-group-warning">${warningBadgeCount} 警告</span>` : ""}
                    </div>
                    <div class="cad-group-details">
                      <span>ACI ${group.aciColor ?? "n/a"}</span>
                      <span>${group.entityCount} 个实体</span>
                      <span>${escapeHtml(formatLengthMeters(group.totalLengthMeters))}</span>
                    </div>
                  </div>
                  <label class="cad-role-field">
                    <span>角色</span>
                    <select data-cad-role-select="${escapeHtml(group.id)}" aria-label="设置 ${escapeHtml(group.layerName || group.id)} CAD 分组角色">
                      ${CAD_IMPORT_ROLE_OPTIONS.map((role) => `
                        <option value="${role.value}" ${group.userRole === role.value ? "selected" : ""}>${role.label}</option>
                      `).join("")}
                    </select>
                  </label>
                </article>
              `;
            }).join("") : `
              <div class="cad-empty-groups">当前筛选下没有分组。</div>
            `}
          </div>
        </section>
      </div>
    `;

    body.querySelectorAll("[data-cad-filter]").forEach((button) => {
      button.addEventListener("click", () => {
        uiState = {
          ...uiState,
          filter: button.dataset.cadFilter,
        };
        render();
      });
    });
    body.querySelectorAll("[data-cad-role-select]").forEach((select) => {
      select.addEventListener("change", (event) => {
        const groupListScrollTop = body.querySelector("#cad-group-list")?.scrollTop ?? null;
        uiState = {
          ...uiState,
          error: null,
          geometryOnlyFallback: null,
        };
        updateGroupRole(select.dataset.cadRoleSelect, event.target.value, {
          restoreGroupListScrollTop: groupListScrollTop,
        });
      });
    });
    body.querySelectorAll(".cad-group-row").forEach((row) => {
      row.addEventListener("mouseenter", () => {
        setActivePreviewGroupId(row.dataset.cadGroupId);
      });
      row.addEventListener("mouseleave", () => {
        setActivePreviewGroupId(null);
      });
      row.addEventListener("focusin", () => {
        setActivePreviewGroupId(row.dataset.cadGroupId);
      });
      row.addEventListener("focusout", (event) => {
        if (!row.contains(event.relatedTarget)) {
          setActivePreviewGroupId(null);
        }
      });
    });
    body.querySelector("#cad-preview-fit-btn")?.addEventListener("click", () => {
      uiState = {
        ...uiState,
        previewTransform: createDefaultCadPreviewTransform(),
      };
      drawCurrentPreview({ warnings });
    });
    drawCurrentPreview({ warnings });
    actions.innerHTML = `
      <button class="welcome-button" id="cad-import-reselect-btn">重新选择文件</button>
      <button class="welcome-button" id="cad-import-confirm-btn" ${canConfirm && !uiState.busy ? "" : "disabled"}>${uiState.busy ? "正在导入…" : "确认导入"}</button>
      ${showGeometryOnlyFallback ? `
        <button class="welcome-button" id="cad-import-geometry-only-btn" ${!uiState.busy ? "" : "disabled"}>仅导入墙/梁/开口，稍后手动画地板区</button>
      ` : ""}
      <button class="overlay-button" id="cad-import-done-btn">暂时关闭</button>
    `;
    actions.querySelector("#cad-import-reselect-btn").addEventListener("click", () => {
      uiState = {
        ...uiState,
        step: CAD_IMPORT_STEP_UPLOAD,
        filter: "all",
        previewTransform: createDefaultCadPreviewTransform(),
        activePreviewGroupId: null,
        error: null,
        geometryOnlyFallback: null,
      };
      render();
      beginUpload();
    });
    actions.querySelector("#cad-import-confirm-btn").addEventListener("click", confirmImport);
    actions.querySelector("#cad-import-geometry-only-btn")?.addEventListener("click", confirmGeometryOnlyImport);
    actions.querySelector("#cad-import-done-btn").addEventListener("click", closeModal);
  }

  function render() {
    closeButton.disabled = uiState.busy;
    closeButton.onclick = closeModal;
    if (!uiState.isOpen) {
      return;
    }
    if (uiState.step === CAD_IMPORT_STEP_CLASSIFY) {
      renderClassificationStep();
      return;
    }
    renderUploadStep();
  }

  async function handleFileSelection() {
    const file = fileInput.files?.[0];
    if (!file) {
      return;
    }

    uiState = {
      ...uiState,
      busy: true,
      error: null,
      geometryOnlyFallback: null,
      step: CAD_IMPORT_STEP_UPLOAD,
      previewTransform: createDefaultCadPreviewTransform(),
      activePreviewGroupId: null,
      result: null,
    };
    render();

    try {
      const result = await createCadImportSessionFromFile({ file });
      if (result.validation.passed) {
        if (typeof setCadImportSession === "function") {
          setCadImportSession(result.session, "cad:import");
        }
        ensureWorkspaceVisible?.({
          status: "DXF 已通过基础校验，请检查分组并确认导入。",
        });
        setStatus?.("DXF 已通过基础校验，请检查分组并确认导入。");
        uiState = {
          ...uiState,
          busy: false,
          step: CAD_IMPORT_STEP_CLASSIFY,
          filter: "all",
          previewTransform: createDefaultCadPreviewTransform(),
          activePreviewGroupId: null,
          result,
          error: null,
          geometryOnlyFallback: null,
        };
        render();
        return;
      }

      clearCadImportSession?.("cad:import");
      uiState = {
        ...uiState,
        busy: false,
        step: CAD_IMPORT_STEP_UPLOAD,
        result,
        error: null,
        geometryOnlyFallback: null,
      };
      render();
    } catch (error) {
      clearCadImportSession?.("cad:import");
      uiState = {
        ...uiState,
        busy: false,
        step: CAD_IMPORT_STEP_UPLOAD,
        result: null,
        error: error instanceof Error ? error : new Error("DXF 导入失败，请重试。"),
        geometryOnlyFallback: null,
      };
      render();
      createToast?.("DXF 导入失败，请重试");
    }
  }

  fileInput.addEventListener("change", handleFileSelection);
  modal.addEventListener("click", (event) => {
    if (event.target === modal && !uiState.busy) {
      closeModal();
    }
  });

  return {
    open() {
      const existingResult = currentDraftSessionResult();
      uiState = {
        ...createInitialUiState(),
        isOpen: true,
        step: existingResult ? CAD_IMPORT_STEP_CLASSIFY : CAD_IMPORT_STEP_UPLOAD,
        result: existingResult,
      };
      openModal();
    },
    close: closeModal,
  };
}
