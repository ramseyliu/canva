import { FURNITURE_CATEGORIES, FURNITURE_LIBRARY, LIGHT_TYPES, getFurnitureModel } from "./catalog.js";

function clampValue(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function createToast(message, timeout = 2200) {
  const host = document.getElementById("toast-layer");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  host.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, timeout);
}

export function setStatus(message) {
  const banner = document.getElementById("status-banner");
  banner.textContent = message;
}

export function showGuidedTooltip() {
  const tooltip = document.getElementById("guided-tooltip");
  tooltip.classList.remove("hidden");
  const dismiss = () => tooltip.classList.add("hidden");
  window.setTimeout(dismiss, 5000);
  document.addEventListener("pointerdown", dismiss, { once: true });
}

function renderWallSelection(panel, selection, actions) {
  panel.innerHTML = `
    <div class="property-row">
      <label>墙厚</label>
      <div>${Math.round(selection.wall.thickness * 100)} cm</div>
    </div>
    <div class="property-row">
      <input id="wall-thickness-slider" type="range" min="10" max="40" step="1" value="${Math.round(selection.wall.thickness * 100)}" />
    </div>
    <div class="property-empty">拖动端点或直接调整墙厚，2D / 3D 会同步。</div>
    <button class="preset-button wide-button" id="delete-wall-btn">删除墙体</button>
  `;
  panel.querySelector("#wall-thickness-slider").addEventListener("input", (event) => {
    actions.onWallThicknessChange(Number(event.target.value) / 100);
  });
  panel.querySelector("#delete-wall-btn").addEventListener("click", actions.onDeleteSelection);
}

function renderBeamSelection(panel, selection, actions) {
  const beam = selection.beam;
  const label = beam.name || beam.label || beam.id;
  const length = Math.round(Math.hypot(beam.end.x - beam.start.x, beam.end.y - beam.start.y) * 100);
  const widthInferred = !Number.isFinite(beam.width) || beam.width <= 0;
  const resolvedWidth = Number.isFinite(beam.width) && beam.width > 0
    ? beam.width
    : Number.isFinite(beam.thickness) && beam.thickness > 0
      ? beam.thickness
      : 0.3;
  const resolvedHeight = Number.isFinite(beam.height) && beam.height > 0 ? beam.height : 0.3;
  const structuralHeight = Number.isFinite(selection.room?.structuralHeight) && selection.room.structuralHeight > 0
    ? selection.room.structuralHeight
    : null;
  const maxBaseHeight = structuralHeight === null ? null : Math.max(structuralHeight - resolvedHeight, 0);
  const resolvedBaseHeight = Number.isFinite(beam.baseHeight) && beam.baseHeight >= 0
    ? beam.baseHeight
    : maxBaseHeight ?? 2.4;
  const width = Math.round(resolvedWidth * 100);
  const height = Math.round(resolvedHeight * 100);
  const baseHeight = Math.round(resolvedBaseHeight * 100);
  const maxBaseHeightCm = maxBaseHeight === null ? null : Math.round(maxBaseHeight * 100);
  panel.innerHTML = `
    <div class="property-row"><label>梁名称</label><div>${label}</div></div>
    <div class="property-row"><label>ID</label><div>${beam.id}</div></div>
    <div class="property-row"><label>长度</label><div>${length} cm</div></div>
    <div class="property-row">
      <label for="beam-lock-toggle">锁定编辑</label>
      <input id="beam-lock-toggle" type="checkbox" role="switch" checked />
    </div>
    <div class="property-row stacked">
      <label for="beam-width-input">宽度${widthInferred ? " *" : ""}</label>
      <input id="beam-width-input" type="number" min="5" max="100" step="1" value="${width}" disabled />
    </div>
    <div class="property-row">
      <input id="beam-width-slider" type="range" min="5" max="100" step="1" value="${width}" disabled />
    </div>
    <div class="property-row stacked">
      <label for="beam-height-input">梁高</label>
      <input id="beam-height-input" type="number" min="5" max="100" step="1" value="${height}" disabled />
    </div>
    <div class="property-row stacked">
      <label for="beam-base-height-input">梁底高度</label>
      <input
        id="beam-base-height-input"
        type="number"
        min="0"
        ${maxBaseHeightCm === null ? "" : `max="${maxBaseHeightCm}"`}
        step="1"
        value="${baseHeight}"
        disabled
      />
      <div id="beam-base-height-hint" class="property-empty" hidden>超出层高</div>
    </div>
    <div class="property-empty">梁可通过 Delete / Backspace、顶部删除工具或下方按钮删除。</div>
    <button class="preset-button wide-button" id="delete-beam-btn">删除梁</button>
  `;
  const lockToggle = panel.querySelector("#beam-lock-toggle");
  const widthInput = panel.querySelector("#beam-width-input");
  const widthSlider = panel.querySelector("#beam-width-slider");
  const heightInput = panel.querySelector("#beam-height-input");
  const baseHeightInput = panel.querySelector("#beam-base-height-input");
  const baseHeightHint = panel.querySelector("#beam-base-height-hint");
  const editableFields = [widthInput, widthSlider, heightInput, baseHeightInput];
  const setLocked = (locked) => {
    editableFields.forEach((field) => {
      field.disabled = locked;
    });
  };
  lockToggle.addEventListener("change", (event) => setLocked(event.target.checked));

  let committedWidth = width;
  let committedHeight = height;
  let committedBaseHeight = baseHeight;
  const commitBoundedCentimeters = (input, key, min, max, getCommitted, setCommitted) => {
    const value = Number(input.value);
    if (!Number.isFinite(value)) return;
    const nextValue = clampValue(Math.round(value), min, max);
    input.value = String(nextValue);
    if (nextValue === getCommitted()) return;
    setCommitted(nextValue);
    actions.onBeamChange?.({ [key]: nextValue / 100 });
  };
  const commitWidth = () => {
    commitBoundedCentimeters(widthInput, "width", 5, 100, () => committedWidth, (value) => {
      committedWidth = value;
      widthSlider.value = String(value);
    });
  };
  const commitHeight = () => {
    commitBoundedCentimeters(heightInput, "height", 5, 100, () => committedHeight, (value) => {
      committedHeight = value;
    });
  };
  const clearBaseHeightError = () => {
    baseHeightInput.setCustomValidity("");
    baseHeightInput.style.borderColor = "";
    baseHeightHint.hidden = true;
  };
  const showBaseHeightError = () => {
    baseHeightInput.setCustomValidity("超出层高");
    baseHeightInput.style.borderColor = "#d63c3c";
    baseHeightHint.hidden = false;
  };
  const commitBaseHeight = () => {
    const value = Number(baseHeightInput.value);
    if (!Number.isFinite(value)) return;
    const nextValue = Math.max(Math.round(value), 0);
    if (maxBaseHeightCm !== null && nextValue > maxBaseHeightCm) {
      showBaseHeightError();
      return;
    }
    clearBaseHeightError();
    baseHeightInput.value = String(nextValue);
    if (nextValue === committedBaseHeight) return;
    committedBaseHeight = nextValue;
    actions.onBeamChange?.({ baseHeight: nextValue / 100 });
  };
  widthInput.addEventListener("input", (event) => {
    widthSlider.value = event.target.value;
  });
  widthSlider.addEventListener("input", (event) => {
    widthInput.value = event.target.value;
  });
  widthInput.addEventListener("change", commitWidth);
  widthInput.addEventListener("blur", commitWidth);
  widthSlider.addEventListener("change", commitWidth);
  widthSlider.addEventListener("blur", commitWidth);
  heightInput.addEventListener("change", commitHeight);
  heightInput.addEventListener("blur", commitHeight);
  baseHeightInput.addEventListener("input", clearBaseHeightError);
  baseHeightInput.addEventListener("change", commitBaseHeight);
  baseHeightInput.addEventListener("blur", commitBaseHeight);
  [widthInput, heightInput, baseHeightInput].forEach((input) => {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      if (input === widthInput) commitWidth();
      if (input === heightInput) commitHeight();
      if (input === baseHeightInput) commitBaseHeight();
      event.target.blur();
    });
  });
  panel.querySelector("#delete-beam-btn").addEventListener("click", actions.onDeleteSelection);
}

function createSliderHistoryGate() {
  let gestureActive = false;
  let historyRecorded = false;
  return {
    beginGesture() {
      gestureActive = true;
      historyRecorded = false;
    },
    endGesture() {
      gestureActive = false;
      historyRecorded = false;
    },
    shouldRecordHistory() {
      if (!gestureActive) return true;
      if (historyRecorded) return false;
      historyRecorded = true;
      return true;
    },
  };
}

const openingSliderHistoryGates = {
  width: createSliderHistoryGate(),
  height: createSliderHistoryGate(),
  baseHeight: createSliderHistoryGate(),
};

function renderOpeningSelection(panel, selection, actions) {
  const opening = selection.opening;
  const width = Math.round(opening.width * 100);
  const height = Math.round(opening.height * 100);
  const baseHeight = Math.round(opening.baseHeight * 100);
  panel.innerHTML = `
    <div class="property-row"><label>开口宽度</label><div>${width} cm</div></div>
    <div class="property-row"><input id="opening-width-slider" type="range" min="40" max="400" step="5" value="${width}" /></div>
    <div class="property-row"><label>开口高度</label><div>${height} cm</div></div>
    <div class="property-row"><input id="opening-height-slider" type="range" min="40" max="300" step="5" value="${height}" /></div>
    <div class="property-row"><label>离地高度</label><div>${baseHeight} cm</div></div>
    <div class="property-row"><input id="opening-base-slider" type="range" min="0" max="250" step="5" value="${baseHeight}" /></div>
    <button class="preset-button wide-button" id="delete-opening-btn">删除开口</button>
  `;
  const bindOpeningSlider = (slider, key, convert) => {
    const gate = openingSliderHistoryGates[key];
    slider.addEventListener("pointerdown", () => gate.beginGesture());
    slider.addEventListener("pointerup", () => gate.endGesture());
    slider.addEventListener("pointercancel", () => gate.endGesture());
    slider.addEventListener("keydown", () => gate.beginGesture());
    slider.addEventListener("keyup", () => gate.endGesture());
    slider.addEventListener("blur", () => gate.endGesture());
    slider.addEventListener("input", (event) => {
      actions.onOpeningChange({ [key]: convert(event.target.value) }, {
        recordHistory: gate.shouldRecordHistory(),
      });
    });
  };
  bindOpeningSlider(panel.querySelector("#opening-width-slider"), "width", (value) => Number(value) / 100);
  bindOpeningSlider(panel.querySelector("#opening-height-slider"), "height", (value) => Number(value) / 100);
  bindOpeningSlider(panel.querySelector("#opening-base-slider"), "baseHeight", (value) => Number(value) / 100);
  panel.querySelector("#delete-opening-btn").addEventListener("click", actions.onDeleteSelection);
}

function renderLightSelection(panel, selection, actions) {
  const light = selection.light;
  panel.innerHTML = `
    <div class="property-row stacked">
      <label>色温 / 颜色</label>
      <input id="light-color-input" type="color" value="${light.color}" />
    </div>
    <div class="property-row"><label>强度</label><div>${Math.round(light.intensity)}</div></div>
    <div class="property-row"><input id="light-intensity-slider" type="range" min="0" max="100" step="1" value="${Math.round(light.intensity)}" /></div>
    <div class="property-row"><label>范围</label><div>${light.range.toFixed(1)} m</div></div>
    <div class="property-row"><input id="light-range-slider" type="range" min="1" max="20" step="0.5" value="${light.range}" /></div>
    ${light.type === "spot" ? `
      <div class="property-row"><label>角度</label><div>${Math.round(light.angle)}</div></div>
      <div class="property-row"><input id="light-angle-slider" type="range" min="10" max="120" step="1" value="${Math.round(light.angle)}" /></div>
    ` : ""}
    <button class="preset-button wide-button" id="delete-light-btn">删除灯光</button>
  `;
  panel.querySelector("#light-color-input").addEventListener("input", (event) => actions.onLightChange({ color: event.target.value }));
  panel.querySelector("#light-intensity-slider").addEventListener("input", (event) => actions.onLightChange({ intensity: Number(event.target.value) }));
  panel.querySelector("#light-range-slider").addEventListener("input", (event) => actions.onLightChange({ range: Number(event.target.value) }));
  const angleSlider = panel.querySelector("#light-angle-slider");
  if (angleSlider) {
    angleSlider.addEventListener("input", (event) => actions.onLightChange({ angle: Number(event.target.value) }));
  }
  panel.querySelector("#delete-light-btn").addEventListener("click", actions.onDeleteSelection);
}

function renderFurnitureSelection(panel, selection, actions) {
  const furniture = selection.furniture;
  const model = getFurnitureModel(furniture.modelId);
  const dimensionBounds = model?.dimensionBounds || {
    width: { min: furniture.dimensions.width, max: furniture.dimensions.width, default: furniture.dimensions.width },
    depth: { min: furniture.dimensions.depth, max: furniture.dimensions.depth, default: furniture.dimensions.depth },
    height: { min: furniture.dimensions.height, max: furniture.dimensions.height, default: furniture.dimensions.height },
  };
  const defaultDimensions = model?.dimensions || { ...furniture.dimensions };
  const width = Math.round(furniture.dimensions.width * 100);
  const depth = Math.round(furniture.dimensions.depth * 100);
  const height = Math.round(furniture.dimensions.height * 100);
  const rotation = Math.round((furniture.rotation || 0) * 180 / Math.PI);
  panel.innerHTML = `
    <div class="property-row"><label>名称</label><div>${furniture.name}</div></div>
    <div class="property-row"><label>宽度</label><div>${width} cm</div></div>
    <div class="property-row"><input id="furniture-width-slider" type="range" min="${Math.round(dimensionBounds.width.min * 100)}" max="${Math.round(dimensionBounds.width.max * 100)}" step="5" value="${width}" /></div>
    <div class="property-row"><label>进深</label><div>${depth} cm</div></div>
    <div class="property-row"><input id="furniture-depth-slider" type="range" min="${Math.round(dimensionBounds.depth.min * 100)}" max="${Math.round(dimensionBounds.depth.max * 100)}" step="5" value="${depth}" /></div>
    <div class="property-row"><label>高度</label><div>${height} cm</div></div>
    <div class="property-row"><input id="furniture-height-slider" type="range" min="${Math.round(dimensionBounds.height.min * 100)}" max="${Math.round(dimensionBounds.height.max * 100)}" step="5" value="${height}" /></div>
    <div class="property-row"><label>旋转</label><div>${rotation}°</div></div>
    <div class="property-row"><input id="furniture-rotation-slider" type="range" min="0" max="360" step="15" value="${rotation}" /></div>
    <button class="preset-button wide-button" id="reset-furniture-dimensions-btn">恢复默认尺寸</button>
    <button class="preset-button wide-button" id="duplicate-furniture-btn">复制家具</button>
    <button class="preset-button wide-button" id="delete-furniture-btn">删除家具</button>
  `;
  const updateDimension = (key, nextValue) => {
    const bounds = dimensionBounds[key];
    actions.onFurnitureChange({
      dimensions: {
        ...furniture.dimensions,
        [key]: clampValue(Number(nextValue) / 100, bounds.min, bounds.max),
      },
    });
  };
  panel.querySelector("#furniture-width-slider").addEventListener("input", (event) => updateDimension("width", event.target.value));
  panel.querySelector("#furniture-depth-slider").addEventListener("input", (event) => updateDimension("depth", event.target.value));
  panel.querySelector("#furniture-height-slider").addEventListener("input", (event) => updateDimension("height", event.target.value));
  panel.querySelector("#furniture-rotation-slider").addEventListener("input", (event) => {
    actions.onFurnitureChange({ rotation: Number(event.target.value) * Math.PI / 180 });
  });
  panel.querySelector("#reset-furniture-dimensions-btn").addEventListener("click", () => {
    actions.onFurnitureChange({ dimensions: { ...defaultDimensions } });
  });
  panel.querySelector("#duplicate-furniture-btn").addEventListener("click", actions.onDuplicateFurniture);
  panel.querySelector("#delete-furniture-btn").addEventListener("click", actions.onDeleteSelection);
}

function getFloorMaterialConfig(selection) {
  const fallback = MATERIAL_PRESETS.floor[0];
  const floorSurface = selection.room || selection.floorZone;
  const activePreset = MATERIAL_PRESETS.floor.find((preset) => (
    preset.id === (selection.material?.presetId || floorSurface?.floorMaterialId)
  )) || fallback;
  return {
    presetId: selection.material?.presetId || floorSurface?.floorMaterialId || activePreset.id,
    albedoColor: selection.material?.albedoColor || selection.material?.color || activePreset.color,
    roughness: typeof selection.material?.roughness === "number" ? selection.material.roughness : activePreset.roughness,
    metallic: typeof selection.material?.metallic === "number" ? selection.material.metallic : activePreset.metallic,
  };
}

function renderRoomSelection(panel, selection, actions) {
  const material = getFloorMaterialConfig(selection);
  const structuralHeightCm = Math.round((selection.room.structuralHeight ?? 3) * 100);
  const finishedHeightCm = Math.round((selection.room.finishedHeight ?? selection.room.structuralHeight ?? 3) * 100);
  panel.innerHTML = `
    <div class="property-row stacked">
      <label>房间名称</label>
      <input id="room-name-input" type="text" value="${selection.room.name}" />
    </div>
    <div class="property-row"><label>面积</label><div>${selection.room.area.toFixed(2)} m²</div></div>
    <div class="property-row stacked">
      <label>层高</label>
      <input id="room-structural-height-input" type="number" min="220" max="400" step="1" value="${structuralHeightCm}" />
    </div>
    <div class="property-row"><label>净高</label><div id="room-finished-height-value">${finishedHeightCm} cm</div></div>
    <div class="property-row stacked">
      <label>地板预设</label>
      <select id="room-floor-preset-select">
        ${MATERIAL_PRESETS.floor.map((preset) => (
          `<option value="${preset.id}" ${preset.id === material.presetId ? "selected" : ""}>${preset.name}</option>`
        )).join("")}
      </select>
    </div>
    <div class="property-row stacked">
      <label>颜色</label>
      <input id="room-floor-color-input" type="color" value="${material.albedoColor}" />
    </div>
    <div class="property-row"><label>粗糙度</label><div>${material.roughness.toFixed(2)}</div></div>
    <div class="property-row"><input id="room-floor-roughness-slider" type="range" min="0" max="1" step="0.01" value="${material.roughness}" /></div>
    <div class="property-row"><label>金属度</label><div>${material.metallic.toFixed(2)}</div></div>
    <div class="property-row"><input id="room-floor-metallic-slider" type="range" min="0" max="1" step="0.01" value="${material.metallic}" /></div>
  `;
  const commitName = (value) => {
    const nextName = value.trim();
    if (!nextName || nextName === selection.room.name) return;
    actions.onRoomNameChange(nextName);
  };
  const nameInput = panel.querySelector("#room-name-input");
  nameInput.addEventListener("change", (event) => commitName(event.target.value));
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      commitName(event.target.value);
      event.target.blur();
    }
  });
  const heightInput = panel.querySelector("#room-structural-height-input");
  const commitHeight = (value) => {
    const nextHeightCm = Number(value);
    if (!Number.isFinite(nextHeightCm)) return;
    const clampedHeightCm = clampValue(Math.round(nextHeightCm), 220, 400);
    if (clampedHeightCm === structuralHeightCm) return;
    heightInput.value = String(clampedHeightCm);
    actions.onRoomStructuralHeightChange(clampedHeightCm / 100);
  };
  heightInput.addEventListener("change", (event) => commitHeight(event.target.value));
  heightInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      commitHeight(event.target.value);
      event.target.blur();
    }
  });
  panel.querySelector("#room-floor-preset-select").addEventListener("change", (event) => {
    const preset = MATERIAL_PRESETS.floor.find((entry) => entry.id === event.target.value);
    if (!preset) return;
    actions.onRoomMaterialChange({
      presetId: preset.id,
      albedoColor: preset.color,
      roughness: preset.roughness,
      metallic: preset.metallic,
    });
  });
  panel.querySelector("#room-floor-color-input").addEventListener("input", (event) => {
    actions.onRoomMaterialChange({ albedoColor: event.target.value });
  });
  panel.querySelector("#room-floor-roughness-slider").addEventListener("input", (event) => {
    actions.onRoomMaterialChange({ roughness: Number(event.target.value) });
  });
  panel.querySelector("#room-floor-metallic-slider").addEventListener("input", (event) => {
    actions.onRoomMaterialChange({ metallic: Number(event.target.value) });
  });
}

function renderFloorZoneSelection(panel, selection, actions) {
  panel.innerHTML = `
    <div class="property-row stacked">
      <label>区域名称</label>
      <input id="floor-zone-name-input" type="text" value="${selection.floorZone.name}" />
    </div>
    <div class="property-row"><label>地板材质</label><div>在下方材质面板中调整</div></div>
    <button class="preset-button wide-button" id="delete-floor-zone-btn">删除地面区域</button>
  `;
  const commitName = (value) => {
    const nextName = value.trim();
    if (!nextName || nextName === selection.floorZone.name) return;
    actions.onFloorZoneNameChange(nextName);
  };
  const nameInput = panel.querySelector("#floor-zone-name-input");
  nameInput.addEventListener("change", (event) => commitName(event.target.value));
  nameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      commitName(event.target.value);
      event.target.blur();
    }
  });
  panel.querySelector("#delete-floor-zone-btn").addEventListener("click", actions.onDeleteSelection);
}

export function renderSelectionPanel(selection, actions) {
  const panel = document.getElementById("selection-panel");
  if (!selection) {
    panel.innerHTML = '<div class="property-empty">选中房间、墙、开口、灯光或家具后，这里会显示对应属性。</div>';
    return;
  }
  if (selection.kind === "room") {
    renderRoomSelection(panel, selection, actions);
    return;
  }
  if (selection.kind === "floorZone") {
    renderFloorZoneSelection(panel, selection, actions);
    return;
  }
  if (selection.kind === "wall") {
    renderWallSelection(panel, selection, actions);
    return;
  }
  if (selection.kind === "beam") {
    renderBeamSelection(panel, selection, actions);
    return;
  }
  if (selection.kind === "opening") {
    renderOpeningSelection(panel, selection, actions);
    return;
  }
  if (selection.kind === "light") {
    renderLightSelection(panel, selection, actions);
    return;
  }
  if (selection.kind === "furniture") {
    renderFurnitureSelection(panel, selection, actions);
    return;
  }
  panel.innerHTML = '<div class="property-empty">当前对象暂无可调属性。</div>';
}

export const MATERIAL_PRESETS = {
  wall: [
    { id: "wall-warm", name: "暖米白", color: "#d8cfbe", roughness: 0.92, metallic: 0.02 },
    { id: "wall-stone", name: "浅岩灰", color: "#b9b5ad", roughness: 0.88, metallic: 0.03 },
    { id: "wall-blue", name: "雾蓝灰", color: "#8ca1ab", roughness: 0.84, metallic: 0.02 },
    { id: "wall-charcoal", name: "炭灰", color: "#4c4e53", roughness: 0.8, metallic: 0.04 },
  ],
  floor: [
    { id: "floor-oak", name: "浅橡木", color: "#9b7c58", roughness: 0.72, metallic: 0.02 },
    { id: "floor-walnut", name: "胡桃木", color: "#6a4a34", roughness: 0.74, metallic: 0.02 },
    { id: "floor-stone", name: "浅石材", color: "#b8b4ab", roughness: 0.9, metallic: 0.02 },
    { id: "floor-dark", name: "深灰砖", color: "#525252", roughness: 0.93, metallic: 0.01 },
  ],
};

export function renderMaterialDock(type, config, callbacks) {
  const dock = document.getElementById("material-dock");
  const host = document.getElementById("material-presets");
  const title = document.getElementById("material-title");
  const applyAllButton = document.getElementById("apply-all-btn");
  const advanced = document.getElementById("material-advanced");

  if (!type || !MATERIAL_PRESETS[type]) {
    dock.classList.add("hidden");
    host.innerHTML = "";
    advanced.classList.add("hidden");
    return;
  }

  dock.classList.remove("hidden");
  title.textContent = type === "wall" ? "墙面材质" : "地板材质";
  host.innerHTML = "";
  MATERIAL_PRESETS[type].forEach((preset) => {
    const button = document.createElement("button");
    button.className = `material-chip ${preset.id === config.presetId ? "is-active" : ""}`;
    button.innerHTML = `
      <div class="material-swatch" style="background:${preset.color}"></div>
      <div class="material-name">${preset.name}</div>
    `;
    button.addEventListener("click", () => callbacks.onSelectPreset(preset));
    host.appendChild(button);
  });

  applyAllButton.classList.remove("hidden");
  applyAllButton.textContent = `应用到全部${type === "wall" ? "墙面" : "地板"}`;
  applyAllButton.onclick = callbacks.onApplyAll;

  advanced.classList.remove("hidden");
  document.getElementById("material-color-input").value = config.albedoColor || config.color;
  document.getElementById("material-roughness-input").value = config.roughness;
  document.getElementById("material-metallic-input").value = config.metallic;
  document.getElementById("material-color-input").oninput = (event) => callbacks.onAdjust({ albedoColor: event.target.value });
  document.getElementById("material-roughness-input").oninput = (event) => callbacks.onAdjust({ roughness: Number(event.target.value) });
  document.getElementById("material-metallic-input").oninput = (event) => callbacks.onAdjust({ metallic: Number(event.target.value) });
}

export function hideMaterialDock() {
  document.getElementById("material-dock").classList.add("hidden");
}

export function renderLightPanel(selection, actions) {
  const panel = document.getElementById("light-panel");
  if (!selection || selection.kind !== "light") {
    panel.innerHTML = '<div class="property-empty">切换到自定义后可添加点光源或射灯。</div>';
    return;
  }
  renderLightSelection(panel, selection, actions);
}

export function renderFurniturePanel(selection, actions) {
  const panel = document.getElementById("furniture-panel");
  if (!selection || selection.kind !== "furniture") {
    panel.innerHTML = '<div class="property-empty">放置家具后可在 3D 中移动、旋转或删除。</div>';
    return;
  }
  renderFurnitureSelection(panel, selection, actions);
}

export function renderFurnitureDock(activeCategory, pendingModelId, onSelectCategory, onPickModel) {
  const dock = document.getElementById("furniture-dock");
  const categoryHost = document.getElementById("furniture-categories");
  const gridHost = document.getElementById("furniture-grid");
  dock.classList.remove("hidden");
  categoryHost.innerHTML = "";
  FURNITURE_CATEGORIES.forEach((category) => {
    const button = document.createElement("button");
    button.className = `furniture-category ${activeCategory === category.id ? "is-active" : ""}`;
    button.textContent = category.name;
    button.addEventListener("click", () => onSelectCategory(category.id));
    categoryHost.appendChild(button);
  });

  gridHost.innerHTML = "";
  (FURNITURE_LIBRARY[activeCategory] || []).forEach((item) => {
    const button = document.createElement("button");
    button.className = `furniture-card ${pendingModelId === item.id ? "is-active" : ""}`;
    button.dataset.modelId = item.id;
    button.dataset.category = item.category || activeCategory;
    button.dataset.shape = item.shape || "";
    button.innerHTML = `
      <div class="furniture-thumb">${item.name}</div>
      <div class="material-name">${item.name}</div>
    `;
    button.addEventListener("click", () => onPickModel(item));
    gridHost.appendChild(button);
  });
}

export function hideFurnitureDock() {
  document.getElementById("furniture-dock").classList.add("hidden");
}

export function promptLightType() {
  const hint = LIGHT_TYPES.map((entry) => `${entry.id}:${entry.name}`).join(" / ");
  const value = window.prompt(`输入灯光类型 (${hint})`, "point");
  return LIGHT_TYPES.find((entry) => entry.id === value)?.id || null;
}

export function renderPlanModal(plans, { onLoadPlan, onDeletePlan, message = "" } = {}) {
  const modal = document.getElementById("plans-modal");
  const host = document.getElementById("plan-list");
  host.innerHTML = "";
  if (message) {
    const notice = document.createElement("div");
    notice.className = "property-empty";
    notice.textContent = message;
    host.appendChild(notice);
  }
  if (!plans.length) {
    const empty = document.createElement("div");
    empty.className = "property-empty";
    empty.textContent = "还没有已保存方案。";
    host.appendChild(empty);
  } else {
    plans.forEach((plan) => {
      const card = document.createElement("div");
      card.className = "plan-card";
      card.innerHTML = `
        <div class="plan-thumb" style="${plan.thumbnail ? `background-image:url('${plan.thumbnail}');` : ""}"></div>
        <div>${plan.name}</div>
        <div class="plan-meta">${new Date(plan.updatedAt).toLocaleString("zh-CN")}</div>
        <div class="plan-actions">
          <button class="preset-button plan-load-btn" type="button">载入</button>
          ${onDeletePlan ? '<button class="overlay-button plan-delete-btn" type="button">删除</button>' : ""}
        </div>
      `;
      card.querySelector(".plan-load-btn")?.addEventListener("click", () => onLoadPlan?.(plan.id));
      card.querySelector(".plan-delete-btn")?.addEventListener("click", () => onDeletePlan?.(plan.id));
      host.appendChild(card);
    });
  }
  modal.classList.remove("hidden");
}

export function hidePlanModal() {
  document.getElementById("plans-modal").classList.add("hidden");
}
