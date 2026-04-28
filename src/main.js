import { createEditor2D } from "./editor2d.js";
import { createCadImportUiController } from "./cad/importUiState.js";
import { createCadImportSceneImportId, writeCadImportToScene } from "./cad/sceneWriter.js";
import { createSamplePlan, createEmptyPlan } from "./sample.js";
import { ProjectActions, State } from "./state.js";
import {
  deletePlanSnapshot,
  exportProjectFilePayload,
  getProjectFileName,
  listPlanSnapshots,
  loadWorkspaceSnapshot,
  loadPlanSnapshot,
  parseProjectFilePayload,
  PLAN_LIST_LIMIT,
  savePlanSnapshot,
} from "./storage.js";
import {
  createToast,
  hideFurnitureDock,
  hideMaterialDock,
  hidePlanModal,
  promptLightType,
  renderFurnitureDock,
  renderFurniturePanel,
  renderLightPanel,
  renderPlanModal,
  renderSelectionPanel,
  setStatus,
  showGuidedTooltip,
} from "./ui.js";
import { createViewer3D } from "./viewer3d.js";

function wireToolbar(editor, viewer, { onDeleteToolClick } = {}) {
  const buttons = [...document.querySelectorAll("[data-tool]")];
  const buttonsByTool = new Map(buttons.map((button) => [button.dataset.tool, button]));

  function activateTool(tool) {
    const button = buttonsByTool.get(tool);
    if (!button || button.disabled) return false;
    buttons.forEach((entry) => entry.classList.remove("is-active"));
    button.classList.add("is-active");
    editor.setTool(tool);
    return true;
  }

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.tool === "delete" && onDeleteToolClick?.()) {
        return;
      }
      activateTool(button.dataset.tool);
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (viewer.isRoaming()) return;
    const target = event.target;
    if (
      target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || target instanceof HTMLSelectElement
      || target?.isContentEditable
    ) {
      return;
    }
    const shortcuts = {
      v: "select",
      w: "wall",
      b: "beam",
      e: "delete",
      o: "opening",
      m: "measure",
    };
    const tool = shortcuts[event.key.toLowerCase()];
    if (!tool) return;
    if (activateTool(tool)) {
      event.preventDefault();
    }
  });

  return { activateTool };
}

function getResolvedSelection() {
  const selection = State.getPrimarySelection();
  if (!selection) return null;
  const project = State.getState().project;

  if (selection.kind === "wall") {
    const wall = project.floorplan.walls.find((entry) => entry.id === selection.id);
    return wall ? { ...selection, wall } : null;
  }
  if (selection.kind === "beam") {
    const beam = project.floorplan.beams.find((entry) => entry.id === selection.id);
    const midpoint = beam
      ? {
          x: (beam.start.x + beam.end.x) / 2,
          y: (beam.start.y + beam.end.y) / 2,
        }
      : null;
    const room = midpoint
      ? project.floorplan.rooms.find((entry) => pointInPolygon(midpoint, entry.polygon)) || null
      : null;
    return beam ? { ...selection, beam, room } : null;
  }
  if (selection.kind === "opening") {
    const opening = project.floorplan.openings.find((entry) => entry.id === selection.id);
    return opening ? { ...selection, opening } : null;
  }
  if (selection.kind === "light") {
    const light = project.lights.find((entry) => entry.id === selection.id);
    return light ? { ...selection, light } : null;
  }
  if (selection.kind === "furniture") {
    const furniture = project.furniture.find((entry) => entry.id === selection.id);
    return furniture ? { ...selection, furniture } : null;
  }
  if (selection.kind === "room") {
    const room = project.floorplan.rooms.find((entry) => entry.id === selection.id);
    return room ? { ...selection, room, material: project.materials[room.id] || null } : null;
  }
  if (selection.kind === "floorZone") {
    const floorZone = project.floorplan.floorZones.find((entry) => entry.id === selection.id);
    return floorZone ? { ...selection, floorZone, material: project.materials[floorZone.id] || null } : null;
  }

  return selection;
}

function pointInPolygon(point, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    const intersects = ((currentPoint.y > point.y) !== (previousPoint.y > point.y))
      && (
        point.x < ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y))
          / ((previousPoint.y - currentPoint.y) || 1e-9)
          + currentPoint.x
      );
    if (intersects) inside = !inside;
  }
  return inside;
}

function isEditableTarget(target) {
  return (
    target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || target?.isContentEditable
  );
}

function getSelectionDeleteLabel(kind) {
  if (kind === "wall") return "墙体";
  if (kind === "beam") return "梁";
  if (kind === "opening") return "开口";
  if (kind === "light") return "灯光";
  if (kind === "furniture") return "家具";
  if (kind === "floorZone") return "地面区域";
  return "对象";
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

function getMissingRuntimeDependencies() {
  return [
    ["Konva", globalThis.Konva],
    ["BABYLON", globalThis.BABYLON],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
}

function showBootFailure(error) {
  const missing = getMissingRuntimeDependencies();
  const reason = missing.length
    ? `缺少运行依赖：${missing.join("、")}。请确认已运行 npm install，并通过项目根目录启动静态服务器。`
    : "应用初始化失败，请查看控制台错误。";
  console.error("[Canvaspace] boot failed", error);
  window.__CANVASPACE__ = false;
  setStatus(reason);
  createToast(reason);

  const footnote = document.querySelector(".welcome-footnote");
  if (footnote) {
    footnote.textContent = reason;
  }
  document.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", () => {
      setStatus(reason);
      createToast(reason);
    });
  });
}

async function boot() {
  const missing = getMissingRuntimeDependencies();
  if (missing.length) {
    throw new Error(`Missing runtime dependencies: ${missing.join(", ")}`);
  }
  const editor = createEditor2D();
  const viewer = await createViewer3D();
  let workspaceRestore = { project: null, status: "unavailable" };
  try {
    workspaceRestore = await loadWorkspaceSnapshot();
  } catch {
    workspaceRestore = { project: null, status: "unavailable" };
  }
  window.__CANVASPACE__ = {
    getState: () => State.getState(),
    getCadImportSession: () => State.getCadImportSession(),
    getPrimarySelection: () => State.getPrimarySelection(),
    undo: () => State.undo(),
    redo: () => State.redo(),
    editor,
    viewer,
  };

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!viewer.isRoaming()) return;
    event.preventDefault();
    event.stopPropagation();
    viewer.exitRoam();
  }, true);

  function deleteCurrentSelection() {
    const current = State.getPrimarySelection();
    if (!current) return false;
    if (current.kind === "wall") {
      State.dispatch({
        type: "DELETE_WALL",
        id: current.id,
        topic: "floorplan:changed",
        recordHistory: true,
      });
    } else if (current.kind === "beam") {
      State.dispatch({
        type: "DELETE_BEAM",
        id: current.id,
        topic: "floorplan:changed",
        recordHistory: true,
      });
    } else if (current.kind === "opening") {
      State.dispatch({
        type: "DELETE_OPENING",
        id: current.id,
        topic: ["openings:changed", "selection:changed"],
        recordHistory: true,
      });
    } else if (current.kind === "light") {
      State.dispatch({
        type: "DELETE_LIGHT",
        id: current.id,
        topic: "lights:changed",
        recordHistory: true,
      });
    } else if (current.kind === "furniture") {
      State.dispatch({
        type: "DELETE_FURNITURE",
        id: current.id,
        topic: "furniture:changed",
        recordHistory: true,
      });
    } else if (current.kind === "floorZone") {
      State.dispatch({
        type: "DELETE_FLOOR_ZONE",
        id: current.id,
        topic: "floorplan:changed",
        recordHistory: true,
      });
      State.runtimePatch((state) => {
        state.runtime.selectedSurface = null;
      }, "surface:selected");
      hideMaterialDock();
    } else if (current.kind === "room") {
      setStatus("房间为派生对象，不能直接删除，请删除边界墙或地板区");
      return true;
    } else {
      return false;
    }
    setStatus(`已删除${getSelectionDeleteLabel(current.kind)}`);
    return true;
  }

  const toolbar = wireToolbar(editor, viewer, { onDeleteToolClick: deleteCurrentSelection });
  document.getElementById("undo-btn").addEventListener("click", () => {
    State.undo();
  });
  document.getElementById("redo-btn").addEventListener("click", () => {
    State.redo();
  });
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || isEditableTarget(event.target)) return;
    const key = event.key.toLowerCase();
    const isRedo = (
      ((event.metaKey || event.ctrlKey) && event.shiftKey && key === "z")
      || ((event.metaKey || event.ctrlKey) && key === "y")
    );
    if (!isRedo) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    State.redo();
  }, true);

  function setActiveLightPresetButton(preset) {
    document.querySelectorAll("[data-light-preset]").forEach((entry) => {
      entry.classList.toggle("is-active", entry.dataset.lightPreset === preset);
    });
  }

  function syncSelectionPanels() {
    const selection = getResolvedSelection();
    renderSelectionPanel(selection, {
      onWallThicknessChange(value) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "wall") return;
        State.dispatch({
          type: "UPDATE_WALL",
          id: current.id,
          changes: { thickness: value },
          topic: "floorplan:changed",
        });
      },
      onOpeningChange(changes, options = {}) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "opening") return;
        State.dispatch({
          type: "UPDATE_OPENING",
          id: current.id,
          changes,
          topic: "openings:changed",
          recordHistory: Boolean(options.recordHistory),
        });
      },
      onBeamChange(changes) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "beam") return;
        State.dispatch({
          type: "UPDATE_BEAM",
          id: current.id,
          changes,
          topic: "floorplan:changed",
          recordHistory: true,
        });
      },
      onLightChange(changes) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "light") return;
        viewer.updateLight(current.id, changes);
      },
      onFurnitureChange(changes) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "furniture") return;
        viewer.updateFurniture(current.id, changes);
      },
      onRoomNameChange(name) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "room") return;
        const room = State.getState().project.floorplan.rooms.find((entry) => entry.id === current.id);
        if (!room || room.name === name) return;
        State.dispatch(ProjectActions.renameRoom(current.id, name, { topic: "floorplan:changed", recordHistory: true }));
      },
      onRoomStructuralHeightChange(structuralHeight) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "room") return;
        const room = State.getState().project.floorplan.rooms.find((entry) => entry.id === current.id);
        if (!room || room.structuralHeight === structuralHeight) return;
        State.dispatch(ProjectActions.updateRoomStructuralHeight(current.id, structuralHeight, {
          topic: "floorplan:changed",
          recordHistory: true,
        }));
      },
      onRoomMaterialChange(changes) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "room") return;
        if (changes?.presetId) {
          const room = State.getState().project.floorplan.rooms.find((entry) => entry.id === current.id);
          const currentPresetId = State.getState().project.materials[current.id]?.presetId || room?.floorMaterialId || null;
          if (currentPresetId === changes.presetId) return;
        }
        State.dispatch(ProjectActions.updateRoomFloorMaterial(current.id, changes, {
          topic: "materials:changed",
          recordHistory: Boolean(changes?.presetId),
        }));
      },
      onFloorZoneNameChange(name) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "floorZone") return;
        const floorZone = State.getState().project.floorplan.floorZones.find((entry) => entry.id === current.id);
        if (!floorZone || floorZone.name === name) return;
        State.dispatch({
          type: "UPDATE_FLOOR_ZONE",
          id: current.id,
          changes: { name },
          topic: "floorplan:changed",
          recordHistory: true,
        });
      },
      onDuplicateFurniture() {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "furniture") return;
        viewer.duplicateFurniture(current.id);
      },
      onDeleteSelection: deleteCurrentSelection,
    });
    renderLightPanel(selection, {
      onLightChange(changes) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "light") return;
        viewer.updateLight(current.id, changes);
      },
      onDeleteSelection: deleteCurrentSelection,
    });
    renderFurniturePanel(selection, {
      onFurnitureChange(changes) {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "furniture") return;
        viewer.updateFurniture(current.id, changes);
      },
      onDuplicateFurniture() {
        const current = State.getPrimarySelection();
        if (!current || current.kind !== "furniture") return;
        viewer.duplicateFurniture(current.id);
      },
      onDeleteSelection: deleteCurrentSelection,
    });
  }

  document.querySelectorAll("[data-light-preset]").forEach((button) => {
    button.addEventListener("click", () => {
      setActiveLightPresetButton(button.dataset.lightPreset);
      viewer.applyLightPreset(button.dataset.lightPreset);
      if (button.dataset.lightPreset === "custom") {
        createToast("已切到自定义灯光，可添加和拖动单灯");
      }
    });
  });

  function renderFurnitureLibrary() {
    const state = State.getState();
    renderFurnitureDock(
      state.runtime.furnitureCategory,
      state.runtime.pendingFurnitureModelId,
      (category) => {
        State.runtimePatch((draft) => {
          draft.runtime.furnitureCategory = category;
        }, "ui:furniture");
        renderFurnitureLibrary();
      },
      (model) => {
        State.runtimePatch((draft) => {
          draft.runtime.pendingFurnitureModelId = model.id;
          draft.runtime.placingFurniture = true;
        }, "ui:furniture");
        renderFurnitureLibrary();
        createToast(`已选中 ${model.name}，在 3D 视口中点击落点放置`);
      },
    );
  }

  const welcomeScreen = document.getElementById("welcome-screen");
  const sampleButton = document.querySelector('[data-action="sample"]');

  window.setTimeout(() => {
    if (!welcomeScreen.classList.contains("hidden")) {
      sampleButton.classList.add("is-primary");
    }
  }, 3000);

  function enterWorkspace(project, fromSample = false) {
    State.replaceProject(project);
    welcomeScreen.classList.add("hidden");
    setStatus(project.floorplan.walls.length ? "试着选中墙体拖动端点，右侧 3D 会实时联动" : "点击画布开始画第一面墙");
    syncSelectionPanels();
    if (fromSample) showGuidedTooltip();
  }

  function showWorkspaceShell({ status = "" } = {}) {
    if (!welcomeScreen.classList.contains("hidden")) {
      enterWorkspace(createEmptyPlan("DXF 导入草稿"));
    }
    if (status) setStatus(status);
  }

  const cadImportInput = document.getElementById("cad-import-input");
  const cadImportController = createCadImportUiController({
    fileInput: cadImportInput,
    modal: document.getElementById("cad-import-modal"),
    getCadImportSession: () => State.getCadImportSession(),
    setCadImportSession: (session, topic) => State.setCadImportSession(session, topic),
    clearCadImportSession: (topic) => State.clearCadImportSession(topic),
    createToast,
    setStatus,
    ensureWorkspaceVisible: showWorkspaceShell,
    onConfirmImport({ commitInput }) {
      const importId = createCadImportSceneImportId();
      let summary = null;
      State.patch((draft) => {
        summary = writeCadImportToScene(draft.project, commitInput, { importId });
        draft.project.selection = null;
        draft.runtime.cadImport = null;
      }, ["floorplan:changed", "selection:changed", "cad:import", "geometry:rebuild"], { recordHistory: true });
      if (typeof editor.fitToContent === "function") {
        editor.fitToContent();
      }
      return summary;
    },
  });

  document.querySelectorAll("[data-action]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.action === "sample") enterWorkspace(createSamplePlan(), true);
      if (button.dataset.action === "new") enterWorkspace(createEmptyPlan("新方案"));
      if (button.dataset.action === "import") cadImportController.open();
    });
  });

  document.getElementById("cad-import-btn").addEventListener("click", () => {
    cadImportController.open();
  });

  async function loadPlanIntoWorkspace(id) {
    try {
      const snapshot = await loadPlanSnapshot(id);
      if (!snapshot?.project) {
        createToast("方案不存在或已被删除");
        return;
      }
      State.replaceProject(snapshot.project);
      hidePlanModal();
      createToast(`已切换到 ${snapshot.name}`);
    } catch (error) {
      if (error?.code === "INVALID_PLAN_SNAPSHOT") {
        createToast("方案已损坏，无法载入");
        return;
      }
      createToast("读取方案失败");
    }
  }

  async function openPlanManager({ message = "" } = {}) {
    const plans = await listPlanSnapshots();
    renderPlanModal(plans, {
      message,
      onLoadPlan: loadPlanIntoWorkspace,
      onDeletePlan: async (id) => {
        await deletePlanSnapshot(id);
        createToast(message ? "已删除方案，可重新保存" : "已删除方案");
        const remainingPlans = await listPlanSnapshots();
        await openPlanManager({
          message: message && remainingPlans.length < PLAN_LIST_LIMIT
            ? "已删除方案，可关闭窗口后重新保存当前方案。"
            : message,
        });
      },
    });
  }

  document.getElementById("save-plan-btn").addEventListener("click", async () => {
    try {
      const project = structuredClone(State.getState().project);
      project.metadata.updatedAt = Date.now();
      project.thumbnail = viewer.exportScreenshotDataUrl();
      await savePlanSnapshot(project);
      await State.clearWorkspaceAutosave();
      createToast("已保存");
    } catch (error) {
      if (error?.code === "PLAN_LIMIT_REACHED") {
        createToast(`最多只能保存 ${PLAN_LIST_LIMIT} 个方案，请先清理旧方案`);
        await openPlanManager({
          message: `已达 ${PLAN_LIST_LIMIT} 个方案上限，请先删除旧方案后再保存当前方案。`,
        });
        return;
      }
      createToast("保存失败，请重试");
    }
  });

  document.getElementById("plans-btn").addEventListener("click", async () => {
    try {
      await openPlanManager();
    } catch {
      createToast("读取方案失败");
    }
  });
  document.getElementById("close-plans-btn").addEventListener("click", hidePlanModal);
  document.getElementById("plans-modal").addEventListener("click", (event) => {
    if (event.target.id === "plans-modal") hidePlanModal();
  });

  const roomImportInput = document.getElementById("room-import-input");
  document.getElementById("import-room-btn").addEventListener("click", () => {
    roomImportInput.value = "";
    roomImportInput.click();
  });
  roomImportInput.addEventListener("change", async () => {
    const file = roomImportInput.files?.[0] || null;
    if (!file) return;
    try {
      const project = parseProjectFilePayload(await file.text());
      hidePlanModal();
      enterWorkspace(project);
      createToast("已导入 .room.json");
    } catch (error) {
      if (error?.code === "INVALID_PROJECT_FILE") {
        createToast("文件格式不正确，无法导入");
        return;
      }
      createToast("导入失败，请重试");
    }
  });

  document.getElementById("export-room-btn").addEventListener("click", () => {
    try {
      const project = State.getState().project;
      const payload = exportProjectFilePayload(project);
      const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" });
      triggerBlobDownload(blob, getProjectFileName(project));
      createToast("已导出当前方案为 .room.json");
    } catch {
      createToast("导出失败，请重试");
    }
  });

  document.getElementById("export-btn").addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = viewer.exportScreenshotDataUrl();
    link.download = `${State.getState().project.metadata.name || "方案"}.png`;
    link.click();
    createToast("已导出当前视角 PNG");
  });

  document.getElementById("add-light-btn").addEventListener("click", () => {
    const type = promptLightType();
    if (!type) return;
    document.querySelectorAll("[data-light-preset]").forEach((entry) => entry.classList.remove("is-active"));
    document.querySelector('[data-light-preset="custom"]').classList.add("is-active");
    viewer.addLight(type);
  });

  document.getElementById("toggle-furniture-btn").addEventListener("click", () => {
    const dock = document.getElementById("furniture-dock");
    if (dock.classList.contains("hidden")) {
      renderFurnitureLibrary();
      return;
    }
    hideFurnitureDock();
    State.runtimePatch((draft) => {
      draft.runtime.pendingFurnitureModelId = null;
      draft.runtime.placingFurniture = false;
    }, "ui:furniture");
  });

  const autosavedProject = workspaceRestore.project || null;
  const initialLightPreset = autosavedProject && autosavedProject.lights.length ? "custom" : "ambient";
  setActiveLightPresetButton(initialLightPreset);
  State.runtimePatch((draft) => {
    draft.runtime.activeLightPreset = initialLightPreset;
  }, "lights:runtime");
  if (autosavedProject) {
    enterWorkspace(autosavedProject);
    createToast("已恢复上次未完成方案");
  } else if (workspaceRestore.status === "invalid") {
    createToast("自动保存已损坏，已跳过恢复");
  }

  toolbar.activateTool(State.getState().currentTool);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (viewer.isRoaming()) return;
      cadImportController.close();
      hidePlanModal();
      hideFurnitureDock();
      State.runtimePatch((draft) => {
        draft.runtime.pendingFurnitureModelId = null;
        draft.runtime.placingFurniture = false;
      }, "ui:furniture");
    }
  });

  State.subscribe("project:replaced", syncSelectionPanels);
  State.subscribe("selection:changed", syncSelectionPanels);
  State.subscribe("floorplan:changed", syncSelectionPanels);
  State.subscribe("openings:changed", syncSelectionPanels);
  State.subscribe("materials:changed", syncSelectionPanels);
  State.subscribe("lights:changed", syncSelectionPanels);
  State.subscribe("furniture:changed", syncSelectionPanels);
  State.subscribe("ui:furniture", () => {
    if (!document.getElementById("furniture-dock").classList.contains("hidden")) {
      renderFurnitureLibrary();
    }
  });

  let frameTimes = [];
  function monitorPerformance(timestamp) {
    frameTimes.push(timestamp);
    frameTimes = frameTimes.filter((time) => timestamp - time <= 1000);
    if (frameTimes.length < 30 && State.getState().runtime.performanceMode !== "low") {
      State.runtimePatch((state) => {
        state.runtime.performanceMode = "low";
      }, "performance:changed");
      viewer.showPerformanceToast();
    }
    requestAnimationFrame(monitorPerformance);
  }
  requestAnimationFrame(monitorPerformance);

  State.runtimePatch((draft) => {
    draft.appReady = true;
  }, "app:ready");
}

boot().catch(showBootFailure);
