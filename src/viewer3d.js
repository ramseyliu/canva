import earcut from "./vendor/earcut.js";
import { FURNITURE_LIBRARY, clampFurnitureDimensions, getFurnitureModel } from "./catalog.js";
import {
  babylonVectorToCamera3DTarget,
  babylonVectorToLightPosition,
  babylonVectorToPlan,
  camera3DTargetToBabylonVector3,
  furnitureToBabylonVector3,
  lightToBabylonVector3,
  planAngleToBabylonYaw,
  planSegmentToBabylonYaw,
  planToBabylonVector3,
} from "./coordinates.js";
import { ProjectActions, State } from "./state.js";
import { clamp, distance, numberRange, uid } from "./utils.js";
import { MATERIAL_PRESETS, createToast, hideMaterialDock, renderMaterialDock } from "./ui.js";

const DEFAULT_ORBIT_ALPHA = -Math.PI / 2;
const OPENING_DRAG_POSITION_MIN = 0.05;
const OPENING_DRAG_POSITION_MAX = 0.95;

function color3FromHex(hex) {
  return BABYLON.Color3.FromHexString(hex);
}

function normalizeSourceColorHex(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : null;
}

function color3ToHex(color) {
  if (!color) return null;
  if (typeof color.toHexString === "function") {
    return color.toHexString().toLowerCase();
  }
  const toChannel = (value) => Math.max(0, Math.min(255, Math.round(value * 255))).toString(16).padStart(2, "0");
  return `#${toChannel(color.r)}${toChannel(color.g)}${toChannel(color.b)}`;
}

function color4FromHex(hex, alpha = 1) {
  const color = BABYLON.Color4.FromHexString(hex);
  color.a = alpha;
  return color;
}

function getPlanPolygonSignedArea(polygon) {
  let area = 0;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    area += (polygon[previous].x * polygon[index].y) - (polygon[index].x * polygon[previous].y);
  }
  return area / 2;
}

function triangulateSurfacePolygon(polygon, normal = "up") {
  if (polygon.length < 3) return [];
  const indices = earcut(polygon.flatMap((point) => [point.x, point.y]));
  const signedArea = getPlanPolygonSignedArea(polygon);
  const directNormal = signedArea >= 0 ? "down" : "up";
  if (directNormal === normal) {
    return indices;
  }
  const reversed = [];
  for (let index = 0; index < indices.length; index += 3) {
    reversed.push(indices[index], indices[index + 2], indices[index + 1]);
  }
  return reversed;
}

function createSurfaceMesh(name, polygon, scene, height = 0, normal = "up") {
  const mesh = new BABYLON.Mesh(name, scene);
  const positions = [];
  polygon.forEach((point) => {
    const position = planToBabylonVector3(BABYLON, point, height);
    positions.push(position.x, position.y, position.z);
  });
  const indices = triangulateSurfacePolygon(polygon, normal);
  const vertexData = new BABYLON.VertexData();
  vertexData.positions = positions;
  vertexData.indices = indices;
  const normals = [];
  BABYLON.VertexData.ComputeNormals(positions, indices, normals);
  vertexData.normals = normals;
  vertexData.applyToMesh(mesh);
  return mesh;
}

function createFurnitureVisual(item, scene) {
  const model = getFurnitureModel(item.modelId);
  const category = item.category || model?.category || null;
  const shape = item.shape || model?.shape || null;
  const box = BABYLON.MeshBuilder.CreateBox(item.id, {
    width: item.dimensions.width,
    depth: item.dimensions.depth,
    height: item.dimensions.height,
    updatable: true,
  }, scene);
  box.position = furnitureToBabylonVector3(BABYLON, item);
  box.rotation.y = planAngleToBabylonYaw(item.rotation || 0);
  const material = new BABYLON.PBRMaterial(`furniture_${item.id}`, scene);
  material.albedoColor = color3FromHex(item.color || "#8a7767");
  material.roughness = 0.88;
  material.alpha = shape === "component-window" ? 0.68 : 1;
  box.material = material;
  box.metadata = {
    type: "furniture",
    id: item.id,
    modelId: item.modelId || null,
    category,
    shape,
    dimensions: { ...item.dimensions },
    color: item.color || "#8a7767",
  };
  return [box];
}

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previous];
    const intersects = ((currentPoint.y > point.y) !== (previousPoint.y > point.y))
      && (point.x < ((previousPoint.x - currentPoint.x) * (point.y - currentPoint.y)) / ((previousPoint.y - currentPoint.y) || 1e-9) + currentPoint.x);
    if (intersects) inside = !inside;
  }
  return inside;
}

function buildWallSegments(wall, openings) {
  const wallLength = distance(wall.start, wall.end);
  if (!openings.length) {
    return [{ centerT: 0.5, width: wallLength, centerY: wall.height / 2, height: wall.height, kind: "wall" }];
  }
  const sorted = [...openings].sort((a, b) => a.position - b.position);
  const segments = [];
  let previousT = 0;
  for (const opening of sorted) {
    const half = (opening.width / wallLength) / 2;
    const startT = clamp(opening.position - half, 0, 1);
    const endT = clamp(opening.position + half, 0, 1);
    if (startT > previousT) {
      const width = (startT - previousT) * wallLength;
      segments.push({
        centerT: previousT + (startT - previousT) / 2,
        width,
        centerY: wall.height / 2,
        height: wall.height,
        kind: "wall",
      });
    }
    if (opening.baseHeight > 0) {
      segments.push({
        centerT: opening.position,
        width: opening.width,
        centerY: opening.baseHeight / 2,
        height: opening.baseHeight,
        kind: "sill",
      });
    }
    const lintelHeight = Math.max(wall.height - (opening.baseHeight + opening.height), 0);
    if (lintelHeight > 0.01) {
      segments.push({
        centerT: opening.position,
        width: opening.width,
        centerY: opening.baseHeight + opening.height + lintelHeight / 2,
        height: lintelHeight,
        kind: "lintel",
      });
    }
    previousT = endT;
  }
  if (previousT < 1) {
    const width = (1 - previousT) * wallLength;
    segments.push({
      centerT: previousT + (1 - previousT) / 2,
      width,
      centerY: wall.height / 2,
      height: wall.height,
      kind: "wall",
    });
  }
  return segments.filter((segment) => segment.width > 0.04 && segment.height > 0.04);
}

function getRoomStructuralHeight(room) {
  return Number.isFinite(room?.structuralHeight) && room.structuralHeight > 0
    ? room.structuralHeight
    : 3;
}

function getBeamWidth(beam) {
  return Number.isFinite(beam?.width) && beam.width > 0
    ? beam.width
    : Number.isFinite(beam?.thickness) && beam.thickness > 0
      ? beam.thickness
      : 0.3;
}

function getBeamHeight(beam) {
  return Number.isFinite(beam?.height) && beam.height > 0 ? beam.height : 0.3;
}

export async function createViewer3D() {
  const host = document.getElementById("viewer-3d");
  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.touchAction = "none";
  canvas.tabIndex = 0;
  host.appendChild(canvas);

  let engine;
  if (BABYLON.WebGPUEngine && BABYLON.WebGPUEngine.IsSupportedAsync) {
    try {
      const supported = await BABYLON.WebGPUEngine.IsSupportedAsync;
      if (supported) {
        engine = new BABYLON.WebGPUEngine(canvas, { antialias: true });
        await engine.initAsync();
      }
    } catch {
      engine = null;
    }
  }
  if (!engine) {
    engine = new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
  }

  const scene = new BABYLON.Scene(engine);
  scene.clearColor = color4FromHex("#101014", 1);
  scene.environmentIntensity = 0.45;
  scene.collisionsEnabled = true;
  scene.environmentTexture = BABYLON.CubeTexture.CreateFromPrefilteredData(
    "https://assets.babylonjs.com/environments/environmentSpecular.env",
    scene,
  );

  const fillLight = new BABYLON.HemisphericLight("fill_light", new BABYLON.Vector3(0.2, 1, 0.1), scene);
  fillLight.intensity = 0.78;
  fillLight.diffuse = color3FromHex("#f3efe8");
  fillLight.groundColor = color3FromHex("#2d3340");

  const camera = new BABYLON.ArcRotateCamera("camera", DEFAULT_ORBIT_ALPHA, 1.05, 14, new BABYLON.Vector3(0, 0, 0), scene);
  camera.lowerBetaLimit = 0.05;
  camera.upperBetaLimit = Math.PI * 0.944;
  camera.lowerRadiusLimit = 1;
  camera.upperRadiusLimit = 40;
  camera.wheelDeltaPercentage = 0.02;
  camera.panningSensibility = 520;
  camera.attachControl(canvas, true);
  scene.activeCamera = camera;
  const initialCamera3D = State.getState().project.camera3D;
  if (initialCamera3D) {
    camera.alpha = initialCamera3D.alpha;
    camera.beta = initialCamera3D.beta;
    camera.radius = initialCamera3D.radius;
    camera.setTarget(camera3DTargetToBabylonVector3(BABYLON, initialCamera3D.target));
  }

  const fpEyeHeight = 1.65;
  const fpColliderHalfHeight = 0.9;
  const fpCamera = new BABYLON.UniversalCamera("fp-camera", new BABYLON.Vector3(0, fpEyeHeight, 0), scene);
  fpCamera.minZ = 0.05;
  fpCamera.speed = 0.12;
  fpCamera.angularSensibility = 4500;
  fpCamera.inertia = 0.06;
  fpCamera.checkCollisions = true;
  fpCamera.applyGravity = false;
  fpCamera.ellipsoid = new BABYLON.Vector3(0.32, fpColliderHalfHeight, 0.32);
  fpCamera.ellipsoidOffset = new BABYLON.Vector3(0, -(fpEyeHeight - fpColliderHalfHeight), 0);
  fpCamera.keysUp = [87];
  fpCamera.keysDown = [83];
  fpCamera.keysLeft = [65];
  fpCamera.keysRight = [68];

  const ground = BABYLON.MeshBuilder.CreateGround("ground-plane", { width: 200, height: 200 }, scene);
  ground.isVisible = false;
  ground.isPickable = true;
  ground.metadata = { type: "ground", id: "ground" };

  const visuals = new Map();
  const runtimeLights = new Map();
  let previousOpeningSignatures = new Map();
  let geometryRebuildCount = 0;
  let dragging = null;
  let roamState = {
    active: false,
    roomId: null,
    pointerLockRequested: false,
  };
  const roamExitButton = document.getElementById("roam-exit-btn");

  function clearVisuals() {
    visuals.forEach((entries) => entries.forEach((mesh) => mesh.dispose()));
    visuals.clear();
  }

  function clearRuntimeLights() {
    runtimeLights.forEach((light) => light.dispose());
    runtimeLights.clear();
  }

  function makePBRMaterial(key, config) {
    const material = new BABYLON.PBRMaterial(key, scene);
    applyPBRMaterialConfig(material, config);
    return material;
  }

  function applyPBRMaterialConfig(material, config) {
    material.albedoColor = color3FromHex(config.albedoColor || config.color);
    material.roughness = Number.isFinite(config.roughness) ? config.roughness : 0.85;
    material.metallic = Number.isFinite(config.metallic) ? config.metallic : 0;
    material.environmentIntensity = 1;
    material.directIntensity = 1;
    material.emissiveColor = material.albedoColor.scale(0.04);
    return material;
  }

  function getMaterialConfig(surfaceId, type, sourceColorHex = null) {
    const saved = State.getState().project.materials[surfaceId];
    const fallback = MATERIAL_PRESETS[type]?.[0] || { color: sourceColorHex || "#d45454", roughness: 0.82, metallic: 0 };
    if (saved) return { ...fallback, ...saved };
    const sourceColor = normalizeSourceColorHex(sourceColorHex);
    return sourceColor ? { ...fallback, albedoColor: sourceColor, color: sourceColor } : fallback;
  }

  function registerVisual(id, mesh) {
    if (!visuals.has(id)) visuals.set(id, []);
    visuals.get(id).push(mesh);
  }

  function buildWall(wall, openings = []) {
    const dx = wall.end.x - wall.start.x;
    const dz = wall.end.y - wall.start.y;
    const angle = planSegmentToBabylonYaw(wall.start, wall.end);
    const config = getMaterialConfig(wall.id, "wall", wall.sourceColorHex);
    const signature = getWallSignature(wall, openings);
    buildWallSegments(wall, openings).forEach((segment, index) => {
      const mesh = BABYLON.MeshBuilder.CreateBox(`${wall.id}_${index}`, {
        width: segment.width,
        height: segment.height,
        depth: wall.thickness,
      }, scene);
      mesh.position = planToBabylonVector3(BABYLON, {
        x: wall.start.x + dx * segment.centerT,
        y: wall.start.y + dz * segment.centerT,
      }, segment.centerY);
      mesh.rotation.y = angle;
      mesh.checkCollisions = true;
      mesh.material = makePBRMaterial(`mat_${wall.id}_${index}`, config);
      mesh.metadata = {
        type: "wall",
        id: wall.id,
        sourceColorHex: normalizeSourceColorHex(wall.sourceColorHex),
        color: normalizeSourceColorHex(config.albedoColor || config.color),
        materialSource: State.getState().project.materials[wall.id] ? "explicit" : "source-or-fallback",
        signature,
      };
      registerVisual(wall.id, mesh);
    });
  }

  function getOpeningsByWall() {
    const project = State.getState().project;
    const openingsByWall = new Map();
    project.floorplan.openings.forEach((opening) => {
      if (!openingsByWall.has(opening.wallId)) openingsByWall.set(opening.wallId, []);
      openingsByWall.get(opening.wallId).push(opening);
    });
    return openingsByWall;
  }

  function buildWalls() {
    const project = State.getState().project;
    const openingsByWall = getOpeningsByWall();
    project.floorplan.walls.forEach((wall) => {
      buildWall(wall, openingsByWall.get(wall.id) || []);
    });
  }

  function getOpeningWorldCenter(wall, opening) {
    return {
      x: wall.start.x + (wall.end.x - wall.start.x) * opening.position,
      y: wall.start.y + (wall.end.y - wall.start.y) * opening.position,
    };
  }

  function buildOpenings() {
    const wallsById = new Map(State.getState().project.floorplan.walls.map((wall) => [wall.id, wall]));
    State.getState().project.floorplan.openings.forEach((opening) => {
      buildOpening(opening, wallsById.get(opening.wallId));
    });
  }

  function buildOpening(opening, wall = null) {
    const hostWall = wall || State.getState().project.floorplan.walls.find((entry) => entry.id === opening.wallId);
    if (!hostWall) return;
    const mesh = BABYLON.MeshBuilder.CreateBox(`opening_${opening.id}`, {
      width: opening.width,
      height: opening.height,
      depth: Math.max(hostWall.thickness * 1.6, 0.12),
    }, scene);
    const center = getOpeningWorldCenter(hostWall, opening);
    mesh.position = planToBabylonVector3(BABYLON, center, opening.baseHeight + opening.height / 2);
    mesh.rotation.y = planSegmentToBabylonYaw(hostWall.start, hostWall.end);
    mesh.isPickable = true;
    mesh.material = new BABYLON.PBRMaterial(`mat_opening_${opening.id}`, scene);
    mesh.material.albedoColor = color3FromHex(normalizeSourceColorHex(opening.sourceColorHex) || "#7eb8c8");
    mesh.material.alpha = 0.24;
    mesh.material.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
    mesh.material.roughness = 0.82;
    mesh.metadata = {
      type: "opening",
      id: opening.id,
      wallId: opening.wallId,
      position: opening.position,
      width: opening.width,
      height: opening.height,
      baseHeight: opening.baseHeight,
      sourceColorHex: normalizeSourceColorHex(opening.sourceColorHex),
      color: normalizeSourceColorHex(opening.sourceColorHex) || "#7eb8c8",
      signature: getOpeningVisualSignature(opening, hostWall),
    };
    registerVisual(opening.id, mesh);
  }

  function buildFloors() {
    State.getState().project.floorplan.rooms.forEach((room) => {
      buildFloor(room);
    });
  }

  function buildFloor(room) {
    const signature = getRoomVisualSignature(room);
    const floor = createSurfaceMesh(`floor_${room.id}`, room.polygon, scene, 0, "up");
    floor.metadata = { type: "floor", id: room.id, signature };
    floor.isPickable = true;
    floor.material = makePBRMaterial(`mat_floor_${room.id}`, getMaterialConfig(room.id, "floor"));
    floor.material.backFaceCulling = true;
    registerVisual(room.id, floor);
  }

  function buildFloorZones() {
    State.getState().project.floorplan.floorZones.forEach((zone) => {
      buildFloorZone(zone);
    });
  }

  function buildFloorZone(zone) {
    const signature = getFloorZoneSignature(zone);
    const floorZone = createSurfaceMesh(`floor_zone_${zone.id}`, zone.polygon, scene, 0.012, "up");
    floorZone.metadata = {
      type: "floorZone",
      id: zone.id,
      roomId: zone.roomId || null,
      name: zone.name,
      floorMaterialId: zone.floorMaterialId || null,
      signature,
    };
    floorZone.isPickable = true;
    floorZone.material = makePBRMaterial(`mat_floor_zone_${zone.id}`, getMaterialConfig(zone.id, "floor"));
    floorZone.material.backFaceCulling = true;
    registerVisual(zone.id, floorZone);
  }

  function buildCeilings() {
    const ceilingRooms = State.getState().project.floorplan.ceiling?.rooms || {};
    State.getState().project.floorplan.rooms.forEach((room) => {
      buildCeiling(room, ceilingRooms);
    });
  }

  function buildCeiling(room, ceilingRooms = State.getState().project.floorplan.ceiling?.rooms || {}) {
    const signature = getRoomVisualSignature(room);
    const height = getRoomStructuralHeight(room);
    const ceiling = createSurfaceMesh(`ceiling_${room.id}`, room.polygon, scene, height, "down");
    const ceilingConfig = ceilingRooms[room.id] || { type: "flat" };
    ceiling.metadata = {
      type: "ceiling",
      id: room.id,
      ceilingType: ceilingConfig.type || "flat",
      height,
      signature,
    };
    ceiling.isPickable = false;
    ceiling.material = new BABYLON.PBRMaterial(`mat_ceiling_${room.id}`, scene);
    ceiling.material.albedoColor = color3FromHex("#e7dfd2");
    ceiling.material.roughness = 0.92;
    ceiling.material.metallic = 0;
    ceiling.material.alpha = 0.82;
    ceiling.material.backFaceCulling = true;
    ceiling.material.environmentIntensity = 0.75;
    registerVisual(room.id, ceiling);
  }

  function findRoomContainingBeam(beam) {
    const midpoint = {
      x: (beam.start.x + beam.end.x) / 2,
      y: (beam.start.y + beam.end.y) / 2,
    };
    return State.getState().project.floorplan.rooms.find((room) => pointInPolygon(midpoint, room.polygon)) || null;
  }

  function resolveBeamBaseHeight(beam, room, height) {
    const structuralHeight = room ? getRoomStructuralHeight(room) : null;
    const inferredBaseHeight = room ? structuralHeight - height : 2.4;
    const baseHeight = Number.isFinite(beam.baseHeight) ? beam.baseHeight : inferredBaseHeight;
    const maxBaseHeight = structuralHeight === null ? Number.POSITIVE_INFINITY : Math.max(structuralHeight - height, 0);
    return clamp(baseHeight, 0, maxBaseHeight);
  }

  function buildBeams() {
    State.getState().project.floorplan.beams.forEach((beam) => {
      buildBeam(beam);
    });
  }

  function buildBeam(beam) {
    const dx = beam.end.x - beam.start.x;
    const dz = beam.end.y - beam.start.y;
    const length = Math.hypot(dx, dz);
    if (!length) return;
    const width = getBeamWidth(beam);
    const height = getBeamHeight(beam);
    const room = findRoomContainingBeam(beam);
    const baseHeight = resolveBeamBaseHeight(beam, room, height);
    const signature = getBeamSignature(beam);
    const mesh = BABYLON.MeshBuilder.CreateBox(`beam_${beam.id}`, {
      width: length,
      height,
      depth: width,
    }, scene);
    mesh.position = planToBabylonVector3(BABYLON, {
      x: (beam.start.x + beam.end.x) / 2,
      y: (beam.start.y + beam.end.y) / 2,
    }, baseHeight + height / 2);
    mesh.rotation.y = planSegmentToBabylonYaw(beam.start, beam.end);
    mesh.isPickable = true;
    mesh.material = new BABYLON.PBRMaterial(`mat_beam_${beam.id}`, scene);
    const sourceColor = normalizeSourceColorHex(beam.sourceColorHex);
    const materialConfig = getMaterialConfig(beam.id, "beam", sourceColor || "#d45454");
    applyPBRMaterialConfig(mesh.material, materialConfig);
    mesh.metadata = {
      type: "beam",
      id: beam.id,
      sourceColorHex: sourceColor,
      color: normalizeSourceColorHex(materialConfig.albedoColor || materialConfig.color),
      materialSource: State.getState().project.materials[beam.id] ? "explicit" : "source-or-fallback",
      width,
      height,
      baseHeight,
      roomId: room?.id || null,
      structuralHeight: room ? getRoomStructuralHeight(room) : null,
      signature,
    };
    registerVisual(beam.id, mesh);
  }

  function buildLights() {
    State.getState().project.lights.forEach((lightDef) => {
      buildLight(lightDef);
    });
  }

  function getLightPosition(lightDef) {
    return lightToBabylonVector3(BABYLON, lightDef);
  }

  function getLightDirection(lightDef) {
    return lightDef.direction
      ? planToBabylonVector3(BABYLON, lightDef.direction, lightDef.direction.height)
      : new BABYLON.Vector3(0, -1, 0);
  }

  function buildLight(lightDef) {
    const marker = BABYLON.MeshBuilder.CreateSphere(`light_marker_${lightDef.id}`, { diameter: 0.34 }, scene);
    marker.position = getLightPosition(lightDef);
    const markerMat = new BABYLON.PBRMaterial(`light_marker_mat_${lightDef.id}`, scene);
    markerMat.emissiveColor = color3FromHex(lightDef.color);
    marker.material = markerMat;
    marker.metadata = { type: "light", id: lightDef.id, lightType: lightDef.type };
    registerVisual(lightDef.id, marker);

    let light;
    if (lightDef.type === "spot") {
      light = new BABYLON.SpotLight(
        lightDef.id,
        getLightPosition(lightDef),
        getLightDirection(lightDef),
        BABYLON.Tools.ToRadians(lightDef.angle || 45),
        8,
        scene,
      );
    } else {
      light = new BABYLON.PointLight(
        lightDef.id,
        getLightPosition(lightDef),
        scene,
      );
    }
    syncRuntimeLight(light, lightDef);
    runtimeLights.set(lightDef.id, light);
  }

  function getRuntimeLight(id) {
    return runtimeLights.get(id) || null;
  }

  function removeRuntimeLight(id) {
    const light = runtimeLights.get(id);
    if (!light) return;
    runtimeLights.delete(id);
    light.dispose();
  }

  function syncRuntimeLight(light, lightDef) {
    if (light.position) {
      light.position.copyFrom(getLightPosition(lightDef));
    }
    if (light.direction && lightDef.type === "spot") {
      light.direction.copyFrom(getLightDirection(lightDef));
      light.angle = BABYLON.Tools.ToRadians(lightDef.angle || 45);
    }
    light.intensity = lightDef.intensity / 10;
    light.range = lightDef.range;
    light.diffuse = color3FromHex(lightDef.color);
  }

  function buildFurniture() {
    State.getState().project.furniture.forEach((item) => {
      buildFurnitureItem(item);
    });
  }

  function buildFurnitureItem(item) {
    createFurnitureVisual(item, scene).forEach((mesh) => {
      mesh.checkCollisions = true;
      registerVisual(item.id, mesh);
    });
  }

  function getVisualMeshes(id) {
    return visuals.get(id) || [];
  }

  function disposeVisualMeshes(id) {
    getVisualMeshes(id).forEach((mesh) => mesh.dispose());
    visuals.delete(id);
  }

  function serializePoint(point) {
    return `${point?.x ?? ""},${point?.y ?? ""}`;
  }

  function getOpeningSignature(opening) {
    return [
      opening.wallId,
      opening.position,
      opening.width,
      opening.height,
      opening.baseHeight,
      opening.sourceColorHex || "",
    ].join("|");
  }

  function getOpeningVisualSignature(opening, wall) {
    return [
      getOpeningSignature(opening),
      serializePoint(wall?.start),
      serializePoint(wall?.end),
      wall?.thickness ?? "",
    ].join("|");
  }

  function refreshOpeningSignatures() {
    previousOpeningSignatures = new Map(
      State.getState().project.floorplan.openings.map((opening) => [opening.id, {
        wallId: opening.wallId,
        signature: getOpeningSignature(opening),
      }]),
    );
  }

  function getWallSignature(wall, openings = []) {
    const openingSignature = openings
      .map((opening) => `${opening.id}:${getOpeningSignature(opening)}`)
      .sort()
      .join(";");
    return [
      serializePoint(wall.start),
      serializePoint(wall.end),
      wall.thickness,
      wall.height,
      wall.sourceColorHex || "",
      openingSignature,
    ].join("|");
  }

  function getBeamSignature(beam) {
    return [
      serializePoint(beam.start),
      serializePoint(beam.end),
      beam.width ?? "",
      beam.thickness ?? "",
      beam.height ?? "",
      beam.baseHeight ?? "",
      beam.sourceColorHex || "",
    ].join("|");
  }

  function getRoomVisualSignature(room) {
    return [
      JSON.stringify(room.polygon || []),
      getRoomStructuralHeight(room),
      room.name || "",
    ].join("|");
  }

  function getFloorZoneSignature(zone) {
    return [
      JSON.stringify(zone.polygon || []),
      zone.roomId || "",
      zone.name || "",
      zone.floorMaterialId || "",
    ].join("|");
  }

  function getVisualSignature(id, type) {
    return getVisualMeshes(id).find((mesh) => mesh.metadata?.type === type)?.metadata?.signature || null;
  }

  function sameFurnitureDimensions(first, second) {
    return first?.width === second?.width
      && first?.depth === second?.depth
      && first?.height === second?.height;
  }

  function syncFurnitureMeshGeometry(mesh, item) {
    if (sameFurnitureDimensions(mesh.metadata?.dimensions, item.dimensions)) return;
    const vertexData = BABYLON.VertexData.CreateBox({
      width: item.dimensions.width,
      depth: item.dimensions.depth,
      height: item.dimensions.height,
    });
    vertexData.applyToMesh(mesh, true);
    mesh.refreshBoundingInfo();
  }

  function syncFurnitureMeshMaterial(mesh, item) {
    const color = item.color || "#8a7767";
    const shape = item.shape || getFurnitureModel(item.modelId)?.shape || null;
    const materialDisposed = typeof mesh.material?.isDisposed === "function" && mesh.material.isDisposed();
    let materialCreated = false;
    if (!mesh.material || materialDisposed) {
      mesh.material = new BABYLON.PBRMaterial(`furniture_${item.id}`, scene);
      mesh.material.roughness = 0.88;
      materialCreated = true;
    }
    if (materialCreated || mesh.metadata?.color !== color) {
      mesh.material.albedoColor = color3FromHex(color);
    }
    mesh.material.alpha = shape === "component-window" ? 0.68 : 1;
  }

  function syncFurnitureVisual(item) {
    const model = getFurnitureModel(item.modelId);
    const category = item.category || model?.category || null;
    const shape = item.shape || model?.shape || null;
    const meshes = getVisualMeshes(item.id);
    if (meshes.length !== 1 || meshes[0].metadata?.type !== "furniture") {
      disposeVisualMeshes(item.id);
      buildFurnitureItem(item);
      return;
    }
    const mesh = meshes[0];
    syncFurnitureMeshGeometry(mesh, item);
    syncFurnitureMeshMaterial(mesh, item);
    mesh.name = item.id;
    mesh.position.copyFrom(furnitureToBabylonVector3(BABYLON, item));
    mesh.rotation.y = planAngleToBabylonYaw(item.rotation || 0);
    mesh.scaling.copyFromFloats(1, 1, 1);
    mesh.metadata = {
      type: "furniture",
      id: item.id,
      modelId: item.modelId || null,
      category,
      shape,
      dimensions: { ...item.dimensions },
      color: item.color || "#8a7767",
    };
    mesh.checkCollisions = true;
  }

  function syncFurnitureVisuals() {
    const furniture = State.getState().project.furniture;
    const activeIds = new Set(furniture.map((item) => item.id));
    Array.from(visuals.entries()).forEach(([id, meshes]) => {
      if (!meshes.some((mesh) => mesh.metadata?.type === "furniture")) return;
      if (activeIds.has(id)) return;
      disposeVisualMeshes(id);
    });
    furniture.forEach(syncFurnitureVisual);
    syncHighlights();
  }

  function rebuildWallVisual(wall, openings = []) {
    disposeVisualMeshes(wall.id);
    buildWall(wall, openings);
  }

  function syncOpeningWallVisuals() {
    const project = State.getState().project;
    const affectedWallIds = new Set();
    const nextOpeningSignatures = new Map();
    project.floorplan.openings.forEach((opening) => {
      const next = {
        wallId: opening.wallId,
        signature: getOpeningSignature(opening),
      };
      nextOpeningSignatures.set(opening.id, next);
      const previous = previousOpeningSignatures.get(opening.id);
      if (!previous || previous.signature !== next.signature) {
        affectedWallIds.add(next.wallId);
        if (previous?.wallId && previous.wallId !== next.wallId) affectedWallIds.add(previous.wallId);
      }
    });
    previousOpeningSignatures.forEach((previous, id) => {
      if (!nextOpeningSignatures.has(id)) affectedWallIds.add(previous.wallId);
    });
    const wallsById = new Map(project.floorplan.walls.map((wall) => [wall.id, wall]));
    const openingsByWall = getOpeningsByWall();
    affectedWallIds.forEach((wallId) => {
      const wall = wallsById.get(wallId);
      if (!wall) {
        disposeVisualMeshes(wallId);
        return;
      }
      rebuildWallVisual(wall, openingsByWall.get(wallId) || []);
    });
    previousOpeningSignatures = nextOpeningSignatures;
    syncHighlights();
  }

  function syncFloorplanVisuals() {
    const project = State.getState().project;
    const openingsByWall = getOpeningsByWall();
    const wallIds = new Set(project.floorplan.walls.map((wall) => wall.id));
    Array.from(visuals.entries()).forEach(([id, meshes]) => {
      if (!meshes.some((mesh) => mesh.metadata?.type === "wall")) return;
      if (!wallIds.has(id)) disposeVisualMeshes(id);
    });
    project.floorplan.walls.forEach((wall) => {
      const openings = openingsByWall.get(wall.id) || [];
      const signature = getWallSignature(wall, openings);
      if (getVisualSignature(wall.id, "wall") === signature) return;
      rebuildWallVisual(wall, openings);
    });

    const roomIds = new Set(project.floorplan.rooms.map((room) => room.id));
    Array.from(visuals.entries()).forEach(([id, meshes]) => {
      if (!meshes.some((mesh) => mesh.metadata?.type === "floor" || mesh.metadata?.type === "ceiling")) return;
      if (!roomIds.has(id)) disposeVisualMeshes(id);
    });
    const ceilingRooms = project.floorplan.ceiling?.rooms || {};
    project.floorplan.rooms.forEach((room) => {
      const signature = getRoomVisualSignature(room);
      if (getVisualSignature(room.id, "floor") === signature && getVisualSignature(room.id, "ceiling") === signature) return;
      disposeVisualMeshes(room.id);
      buildFloor(room);
      buildCeiling(room, ceilingRooms);
    });

    const floorZoneIds = new Set(project.floorplan.floorZones.map((zone) => zone.id));
    Array.from(visuals.entries()).forEach(([id, meshes]) => {
      if (!meshes.some((mesh) => mesh.metadata?.type === "floorZone")) return;
      if (!floorZoneIds.has(id)) disposeVisualMeshes(id);
    });
    project.floorplan.floorZones.forEach((zone) => {
      const signature = getFloorZoneSignature(zone);
      if (getVisualSignature(zone.id, "floorZone") === signature) return;
      disposeVisualMeshes(zone.id);
      buildFloorZone(zone);
    });

    const beamIds = new Set(project.floorplan.beams.map((beam) => beam.id));
    Array.from(visuals.entries()).forEach(([id, meshes]) => {
      if (!meshes.some((mesh) => mesh.metadata?.type === "beam")) return;
      if (!beamIds.has(id)) disposeVisualMeshes(id);
    });
    project.floorplan.beams.forEach((beam) => {
      const signature = getBeamSignature(beam);
      if (getVisualSignature(beam.id, "beam") === signature) return;
      disposeVisualMeshes(beam.id);
      buildBeam(beam);
    });

    syncOpeningVisuals();
    refreshOpeningSignatures();
    syncHighlights();
  }

  function buildRoomVisuals(room) {
    const ceilingRooms = State.getState().project.floorplan.ceiling?.rooms || {};
    buildFloor(room);
    buildCeiling(room, ceilingRooms);
  }

  function rebuildRoomVisuals(room) {
    disposeVisualMeshes(room.id);
    buildRoomVisuals(room);
    State.getState().project.floorplan.beams
      .filter((beam) => findRoomContainingBeam(beam)?.id === room.id)
      .forEach(updateBeamInPlace);
  }

  function getMaterialTypeForMesh(mesh) {
    if (mesh.metadata?.type === "wall") return "wall";
    if (mesh.metadata?.type === "floor" || mesh.metadata?.type === "floorZone") return "floor";
    if (mesh.metadata?.type === "beam") return "beam";
    return null;
  }

  function updateMaterialInPlace(surfaceId) {
    getVisualMeshes(surfaceId).forEach((mesh) => {
      const materialType = getMaterialTypeForMesh(mesh);
      if (!materialType) return;
      if (!mesh.material || typeof mesh.material.getClassName !== "function" || mesh.material.getClassName() !== "PBRMaterial") {
        mesh.material = new BABYLON.PBRMaterial(`mat_${materialType}_${surfaceId}`, scene);
      }
      const config = getMaterialConfig(surfaceId, materialType, mesh.metadata?.sourceColorHex);
      applyPBRMaterialConfig(mesh.material, config);
      mesh.material.backFaceCulling = materialType === "floor" ? true : mesh.material.backFaceCulling;
      mesh.metadata = {
        ...mesh.metadata,
        color: normalizeSourceColorHex(config.albedoColor || config.color),
        materialSource: State.getState().project.materials[surfaceId] ? "explicit" : "source-or-fallback",
      };
    });
  }

  function updateBeamInPlace(beam) {
    const meshes = getVisualMeshes(beam.id).filter((mesh) => mesh.metadata?.type === "beam");
    if (!meshes.length) {
      buildBeam(beam);
      return;
    }
    const mesh = meshes[0];
    const dx = beam.end.x - beam.start.x;
    const dz = beam.end.y - beam.start.y;
    const length = Math.hypot(dx, dz);
    if (!length) {
      mesh.isVisible = false;
      return;
    }
    const width = getBeamWidth(beam);
    const height = getBeamHeight(beam);
    const room = findRoomContainingBeam(beam);
    const baseHeight = resolveBeamBaseHeight(beam, room, height);
    const vertexData = BABYLON.VertexData.CreateBox({
      width: length,
      height,
      depth: width,
    });
    vertexData.applyToMesh(mesh, true);
    mesh.refreshBoundingInfo();
    mesh.name = `beam_${beam.id}`;
    mesh.position.copyFrom(planToBabylonVector3(BABYLON, {
      x: (beam.start.x + beam.end.x) / 2,
      y: (beam.start.y + beam.end.y) / 2,
    }, baseHeight + height / 2));
    mesh.rotation.y = planSegmentToBabylonYaw(beam.start, beam.end);
    mesh.scaling.copyFromFloats(1, 1, 1);
    mesh.isVisible = true;
    mesh.isPickable = true;
    const sourceColor = normalizeSourceColorHex(beam.sourceColorHex);
    if (!mesh.material || typeof mesh.material.getClassName !== "function" || mesh.material.getClassName() !== "PBRMaterial") {
      mesh.material = new BABYLON.PBRMaterial(`mat_beam_${beam.id}`, scene);
    }
    const materialConfig = getMaterialConfig(beam.id, "beam", sourceColor || "#d45454");
    applyPBRMaterialConfig(mesh.material, materialConfig);
    mesh.metadata = {
      type: "beam",
      id: beam.id,
      sourceColorHex: sourceColor,
      color: normalizeSourceColorHex(materialConfig.albedoColor || materialConfig.color),
      materialSource: State.getState().project.materials[beam.id] ? "explicit" : "source-or-fallback",
      width,
      height,
      baseHeight,
      roomId: room?.id || null,
      structuralHeight: room ? getRoomStructuralHeight(room) : null,
      signature: getBeamSignature(beam),
    };
  }

  function removeLightVisual(id) {
    disposeVisualMeshes(id);
    removeRuntimeLight(id);
  }

  function updateLightInPlace(lightDef) {
    const marker = getVisualMeshes(lightDef.id).find((mesh) => mesh.metadata?.type === "light");
    const runtimeLight = getRuntimeLight(lightDef.id);
    if (!marker || !runtimeLight || marker.metadata?.lightType !== lightDef.type) {
      removeLightVisual(lightDef.id);
      buildLight(lightDef);
      return;
    }
    marker.position.copyFrom(getLightPosition(lightDef));
    if (marker.material?.emissiveColor) {
      marker.material.emissiveColor = color3FromHex(lightDef.color);
    }
    marker.metadata = { type: "light", id: lightDef.id, lightType: lightDef.type };
    syncRuntimeLight(runtimeLight, lightDef);
  }

  function rebuildOpeningHostWalls(opening, previousWallId = null) {
    const project = State.getState().project;
    const wallsById = new Map(project.floorplan.walls.map((wall) => [wall.id, wall]));
    const openingsByWall = getOpeningsByWall();
    const wallIds = new Set([opening?.wallId, previousWallId].filter(Boolean));
    wallIds.forEach((wallId) => {
      const wall = wallsById.get(wallId);
      if (!wall) {
        disposeVisualMeshes(wallId);
        return;
      }
      rebuildWallVisual(wall, openingsByWall.get(wallId) || []);
    });
  }

  function updateOpeningInPlace(opening) {
    const wall = State.getState().project.floorplan.walls.find((entry) => entry.id === opening.wallId);
    if (!wall) {
      disposeVisualMeshes(opening.id);
      return;
    }
    const meshes = getVisualMeshes(opening.id).filter((mesh) => mesh.metadata?.type === "opening");
    const signature = getOpeningVisualSignature(opening, wall);
    if (meshes.length !== 1) {
      disposeVisualMeshes(opening.id);
      buildOpening(opening, wall);
      return;
    }
    const mesh = meshes[0];
    const vertexData = BABYLON.VertexData.CreateBox({
      width: opening.width,
      height: opening.height,
      depth: Math.max(wall.thickness * 1.6, 0.12),
    });
    vertexData.applyToMesh(mesh, true);
    mesh.refreshBoundingInfo();
    mesh.position.copyFrom(planToBabylonVector3(BABYLON, getOpeningWorldCenter(wall, opening), opening.baseHeight + opening.height / 2));
    mesh.rotation.y = planSegmentToBabylonYaw(wall.start, wall.end);
    mesh.isPickable = true;
    if (!mesh.material || typeof mesh.material.getClassName !== "function" || mesh.material.getClassName() !== "PBRMaterial") {
      mesh.material = new BABYLON.PBRMaterial(`mat_opening_${opening.id}`, scene);
    }
    mesh.material.albedoColor = color3FromHex(normalizeSourceColorHex(opening.sourceColorHex) || "#7eb8c8");
    mesh.material.alpha = 0.24;
    mesh.material.transparencyMode = BABYLON.Material.MATERIAL_ALPHABLEND;
    mesh.metadata = {
      type: "opening",
      id: opening.id,
      wallId: opening.wallId,
      position: opening.position,
      width: opening.width,
      height: opening.height,
      baseHeight: opening.baseHeight,
      sourceColorHex: normalizeSourceColorHex(opening.sourceColorHex),
      color: normalizeSourceColorHex(opening.sourceColorHex) || "#7eb8c8",
      signature,
    };
  }

  function syncOpeningVisuals(wallId = null) {
    const project = State.getState().project;
    const wallsById = new Map(project.floorplan.walls.map((wall) => [wall.id, wall]));
    const openings = wallId
      ? project.floorplan.openings.filter((opening) => opening.wallId === wallId)
      : project.floorplan.openings;
    const activeIds = new Set(project.floorplan.openings.map((opening) => opening.id));
    Array.from(visuals.entries()).forEach(([id, meshes]) => {
      if (!meshes.some((mesh) => mesh.metadata?.type === "opening")) return;
      if (!activeIds.has(id)) disposeVisualMeshes(id);
    });
    openings.forEach((opening) => {
      const wall = wallsById.get(opening.wallId);
      const signature = wall ? getOpeningVisualSignature(opening, wall) : null;
      if (signature && getVisualSignature(opening.id, "opening") === signature) return;
      updateOpeningInPlace(opening);
    });
  }

  const SCENE_HANDLERS = {
    wall: {
      add(entity) {
        buildWall(entity, getOpeningsByWall().get(entity.id) || []);
        syncOpeningVisuals(entity.id);
      },
      update(entity) {
        rebuildWallVisual(entity, getOpeningsByWall().get(entity.id) || []);
        syncOpeningVisuals(entity.id);
      },
      remove(id) {
        disposeVisualMeshes(id);
      },
    },
    beam: {
      add: buildBeam,
      update: updateBeamInPlace,
      remove: disposeVisualMeshes,
    },
    opening: {
      add(entity) {
        rebuildOpeningHostWalls(entity);
        updateOpeningInPlace(entity);
        previousOpeningSignatures.set(entity.id, {
          wallId: entity.wallId,
          signature: getOpeningSignature(entity),
        });
      },
      update(entity) {
        const previous = previousOpeningSignatures.get(entity.id);
        rebuildOpeningHostWalls(entity, previous?.wallId || null);
        updateOpeningInPlace(entity);
        previousOpeningSignatures.set(entity.id, {
          wallId: entity.wallId,
          signature: getOpeningSignature(entity),
        });
      },
      remove(id) {
        const previous = previousOpeningSignatures.get(id);
        rebuildOpeningHostWalls(previous ? { wallId: previous.wallId } : null);
        disposeVisualMeshes(id);
        previousOpeningSignatures.delete(id);
      },
    },
    room: {
      add: buildRoomVisuals,
      update: rebuildRoomVisuals,
      remove: disposeVisualMeshes,
    },
    floorZone: {
      add: buildFloorZone,
      update(entity) {
        disposeVisualMeshes(entity.id);
        buildFloorZone(entity);
      },
      remove: disposeVisualMeshes,
    },
    furniture: {
      add: buildFurnitureItem,
      update: syncFurnitureVisual,
      remove: disposeVisualMeshes,
    },
    light: {
      add: buildLight,
      update: updateLightInPlace,
      remove: removeLightVisual,
    },
    material: {
      update: updateMaterialInPlace,
    },
  };

  function reconcileSceneDiff(diff) {
    let materialChanged = false;
    diff.forEach((change) => {
      const handler = SCENE_HANDLERS[change.type];
      if (!handler) return;
      if (change.type === "material") {
        materialChanged = true;
        handler.update(change.surfaceId);
        return;
      }
      if (change.op === "add") handler.add?.(change.entity);
      if (change.op === "update") handler.update?.(change.entity);
      if (change.op === "remove") handler.remove?.(change.id);
    });
    if (materialChanged) {
      updateMaterialDock();
    }
    const sourceTopics = Array.isArray(diff.sourceTopic) ? diff.sourceTopic : [diff.sourceTopic];
    if (!roamState.active && (sourceTopics.includes("project:replaced") || sourceTopics.includes("geometry:rebuild"))) {
      focusCameraToPlan();
    }
    syncHighlights();
  }

  function syncFurnitureDragPreview(id, position) {
    getVisualMeshes(id).forEach((mesh) => {
      mesh.position.copyFrom(planToBabylonVector3(BABYLON, position, mesh.position.y));
    });
  }

  function syncLightDragPreview(id, position) {
    const babylonPosition = planToBabylonVector3(BABYLON, position.position || position, position.height);
    getVisualMeshes(id).forEach((mesh) => {
      mesh.position.copyFrom(babylonPosition);
    });
    const light = runtimeLights.get(id);
    if (light?.position) {
      light.position.copyFrom(babylonPosition);
    }
  }

  function projectOpeningPositionOnWall(opening, wall, point) {
    const wallLength = distance(wall.start, wall.end);
    if (!(wallLength > 0)) return opening.position;
    const wallDx = wall.end.x - wall.start.x;
    const wallDy = wall.end.y - wall.start.y;
    const pointDx = point.x - wall.start.x;
    const pointDy = point.y - wall.start.y;
    const t = ((pointDx * wallDx) + (pointDy * wallDy)) / (wallLength * wallLength);
    return clamp(t, OPENING_DRAG_POSITION_MIN, OPENING_DRAG_POSITION_MAX);
  }

  function syncOpeningDragPreview(id, position) {
    const opening = State.getState().project.floorplan.openings.find((entry) => entry.id === id);
    if (!opening) return;
    const project = State.getState().project;
    const wall = project.floorplan.walls.find((entry) => entry.id === opening.wallId);
    if (!wall) return;
    const previewOpening = { ...opening, position };
    const previewWallOpenings = project.floorplan.openings.map((entry) => (
      entry.id === id ? previewOpening : entry
    )).filter((entry) => entry.wallId === wall.id);
    rebuildWallVisual(wall, previewWallOpenings);
    const center = getOpeningWorldCenter(wall, previewOpening);
    getVisualMeshes(id).forEach((mesh) => {
      if (mesh.metadata?.type !== "opening") return;
      mesh.position.copyFrom(planToBabylonVector3(BABYLON, center, previewOpening.baseHeight + previewOpening.height / 2));
      mesh.rotation.y = planSegmentToBabylonYaw(wall.start, wall.end);
      mesh.metadata = {
        ...mesh.metadata,
        position,
      };
    });
  }

  function createDragSession(kind, id, pickedMesh, pickedPoint, pointerId = null) {
    const currentOpening = kind === "opening"
      ? State.getState().project.floorplan.openings.find((entry) => entry.id === id)
      : null;
    const previewPosition = kind === "opening"
      ? currentOpening?.position ?? 0.5
      : kind === "light"
        ? babylonVectorToLightPosition(pickedMesh.position)
        : babylonVectorToPlan(pickedMesh.position);
    const grabPoint = pickedPoint?.clone() || pickedMesh.position.clone();
    const constraintPlaneOrigin = new BABYLON.Vector3(0, grabPoint.y, 0);
    return {
      kind,
      id,
      moved: false,
      cameraState: {
        alpha: camera.alpha,
        beta: camera.beta,
        radius: camera.radius,
        target: camera.getTarget().clone(),
      },
      pointerId: typeof pointerId === "number" ? pointerId : null,
      previewPosition,
      startPosition: typeof previewPosition === "number" ? previewPosition : { ...previewPosition },
      dragPlane: BABYLON.Plane.FromPositionAndNormal(
        constraintPlaneOrigin,
        new BABYLON.Vector3(0, 1, 0),
      ),
      grabPoint,
      lockedY: pickedMesh.position.y,
    };
  }

  function setDragPointerCapture(pointerId) {
    if (typeof pointerId !== "number" || typeof canvas.setPointerCapture !== "function") return;
    try {
      canvas.setPointerCapture(pointerId);
    } catch {
      // Pointer capture is a best-effort safeguard for release/cancel cleanup.
    }
  }

  function releaseDragPointerCapture(pointerId) {
    if (typeof pointerId !== "number" || typeof canvas.releasePointerCapture !== "function") return;
    try {
      canvas.releasePointerCapture(pointerId);
    } catch {
      // Ignore release failures; cleanup still needs to restore camera controls.
    }
  }

  function getDragPlanePoint(session, screenX = scene.pointerX, screenY = scene.pointerY) {
    restoreDragCamera(session);
    const ray = scene.createPickingRay(screenX, screenY, BABYLON.Matrix.Identity(), scene.activeCamera);
    const hitDistance = ray.intersectsPlane(session.dragPlane);
    if (hitDistance == null || hitDistance < 0) return null;
    return ray.origin.add(ray.direction.scale(hitDistance));
  }

  function getPointerCanvasPoint(event) {
    if (!event) return null;
    const rect = canvas.getBoundingClientRect();
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      return {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
    }
    if (Number.isFinite(event.offsetX) && Number.isFinite(event.offsetY)) {
      return {
        x: event.offsetX,
        y: event.offsetY,
      };
    }
    return null;
  }

  function getDragPreviewPosition(session, planePoint) {
    const planePlan = babylonVectorToPlan(planePoint);
    const grabPlan = babylonVectorToPlan(session.grabPoint);
    const deltaX = planePlan.x - grabPlan.x;
    const deltaY = planePlan.y - grabPlan.y;
    if (session.kind === "opening") {
      const opening = State.getState().project.floorplan.openings.find((entry) => entry.id === session.id);
      const wall = opening
        ? State.getState().project.floorplan.walls.find((entry) => entry.id === opening.wallId)
        : null;
      if (!opening || !wall) return session.startPosition;
      const startCenter = getOpeningWorldCenter(wall, { ...opening, position: session.startPosition });
      return projectOpeningPositionOnWall(opening, wall, {
        x: startCenter.x + deltaX,
        y: startCenter.y + deltaY,
      });
    }
    if (session.kind === "light") {
      return {
        position: {
          x: session.startPosition.position.x + deltaX,
          y: session.startPosition.position.y + deltaY,
        },
        height: session.startPosition.height,
      };
    }
    return {
      x: session.startPosition.x + deltaX,
      y: session.startPosition.y + deltaY,
    };
  }

  function syncDragPreview(session, position) {
    restoreDragCamera(session);
    if (session.kind === "light") {
      syncLightDragPreview(session.id, position);
      return;
    }
    if (session.kind === "opening") {
      syncOpeningDragPreview(session.id, position);
      return;
    }
    syncFurnitureDragPreview(session.id, position);
  }

  function restoreDragPreview(session) {
    syncDragPreview(session, session.startPosition);
  }

  function restoreDragCamera(session) {
    if (!session?.cameraState || scene.activeCamera !== camera) return;
    camera.alpha = session.cameraState.alpha;
    camera.beta = session.cameraState.beta;
    camera.radius = session.cameraState.radius;
    camera.setTarget(session.cameraState.target);
  }

  function cleanupDragSession(session) {
    if (!session) return;
    if (dragging === session) {
      dragging = null;
    }
    releaseDragPointerCapture(session.pointerId);
    restoreDragCamera(session);
    camera.attachControl(canvas, true);
  }

  function cancelDrag() {
    if (!dragging) return;
    const activeDrag = dragging;
    restoreDragPreview(activeDrag);
    cleanupDragSession(activeDrag);
    syncHighlights();
  }

  function focusCameraToPlan() {
    const walls = State.getState().project.floorplan.walls;
    if (!walls.length) return;
    const points = walls.flatMap((wall) => [wall.start, wall.end]);
    const xRange = numberRange(points.map((point) => point.x));
    const yRange = numberRange(points.map((point) => point.y));
    if (!xRange || !yRange) return;
    const centerPlan = {
      x: (xRange.min + xRange.max) / 2,
      y: (yRange.min + yRange.max) / 2,
    };
    const center = planToBabylonVector3(BABYLON, centerPlan, 0);
    camera.setTarget(center);
    camera.radius = Math.max(xRange.max - xRange.min, yRange.max - yRange.min) * 1.7 + 4;
    State.runtimePatch((state) => {
      state.project.camera3D = {
        alpha: camera.alpha,
        beta: camera.beta,
        radius: camera.radius,
        target: babylonVectorToCamera3DTarget(center),
      };
    }, "camera3d:changed");
  }

  function rebuildSceneGeometry({ focusCamera = false } = {}) {
    geometryRebuildCount += 1;
    clearVisuals();
    clearRuntimeLights();
    buildWalls();
    buildOpenings();
    buildFloors();
    buildFloorZones();
    buildCeilings();
    buildBeams();
    buildLights();
    buildFurniture();
    refreshOpeningSignatures();
    if (focusCamera && !roamState.active) {
      focusCameraToPlan();
    }
    syncHighlights();
  }

  function getSelectionVisual(id) {
    return visuals.get(id) || [];
  }

  function findRoomAtPickedPoint(point) {
    if (!point) return null;
    return State.getState().project.floorplan.rooms.find((room) => pointInPolygon(babylonVectorToPlan(point), room.polygon)) || null;
  }

  function shouldPreferRoomSelection(metadata, pick, roomFromGround, groundPick = null) {
    if (!roomFromGround || !metadata) return false;
    if (metadata.type === "floor" || metadata.type === "ground") return true;
    if (metadata.type !== "wall") return false;
    if (groundPick?.hit && State.getPrimarySelection()?.kind === "wall") return true;
    return (pick?.pickedPoint?.y ?? Number.POSITIVE_INFINITY) <= 0.08;
  }

  function setRoamOverlayVisible(visible) {
    roamExitButton.classList.toggle("hidden", !visible);
  }

  function getRoomPickAt(screenX, screenY) {
    const topPick = scene.pick(screenX, screenY, (mesh) => mesh !== ground);
    const metadata = topPick?.pickedMesh?.metadata || null;
    const groundPick = scene.pick(screenX, screenY, (mesh) => mesh === ground);
    const directRoom = metadata?.type === "floor"
      ? State.getState().project.floorplan.rooms.find((room) => room.id === metadata.id) || null
      : null;
    const roomFromGround = findRoomAtPickedPoint(groundPick?.pickedPoint || topPick?.pickedPoint);
    const blockedByTopHit = metadata?.type === "furniture" || metadata?.type === "light" || metadata?.type === "opening";
    const resolvedRoom = directRoom
      || (!blockedByTopHit && roomFromGround ? roomFromGround : null);

    return {
      groundPick,
      metadata,
      room: resolvedRoom,
      topPick,
    };
  }

  function alignFpCameraForward(position) {
    const orbitPosition = camera.position;
    const orbitTarget = camera.getTarget();
    const forward = orbitTarget.subtract(orbitPosition);
    forward.y = 0;
    if (forward.lengthSquared() < 1e-6) {
      forward.x = 0;
      forward.z = 1;
    }
    forward.normalize();
    fpCamera.position.copyFrom(position);
    fpCamera.setTarget(position.add(new BABYLON.Vector3(forward.x, 0, forward.z)));
  }

  function enterRoamAtPoint(point, roomId = null) {
    if (!point || roamState.active) return false;
    roamState = {
      active: true,
      roomId,
      pointerLockRequested: false,
    };
    dragging = null;
    camera.detachControl(canvas);
    alignFpCameraForward(new BABYLON.Vector3(point.x, fpEyeHeight, point.z));
    scene.activeCamera = fpCamera;
    fpCamera.attachControl(canvas, true);
    canvas.focus();
    setRoamOverlayVisible(true);
    return true;
  }

  function requestRoamPointerLock() {
    if (!roamState.active || typeof canvas.requestPointerLock !== "function") return;
    roamState.pointerLockRequested = true;
    try {
      const maybePromise = canvas.requestPointerLock();
      if (maybePromise?.catch) {
        maybePromise.catch(() => {});
      }
    } catch {
      roamState.pointerLockRequested = false;
    }
  }

  function exitRoam() {
    if (!roamState.active) return false;
    roamState = {
      active: false,
      roomId: null,
      pointerLockRequested: false,
    };
    dragging = null;
    fpCamera.detachControl(canvas);
    scene.activeCamera = camera;
    camera.attachControl(canvas, true);
    setRoamOverlayVisible(false);
    if (document.pointerLockElement === canvas && typeof document.exitPointerLock === "function") {
      document.exitPointerLock();
    }
    return true;
  }

  function setViewerSelection(selection, selectedSurface = null, runtimeTopic = "surface:selected") {
    State.runtimePatch((state) => {
      state.runtime.selectedSurface = selectedSurface;
    }, runtimeTopic);
    const currentSelection = State.getPrimarySelection();
    const nextSelection = selection || null;
    const selectionChanged = currentSelection?.kind !== nextSelection?.kind || currentSelection?.id !== nextSelection?.id;
    if (selectionChanged) {
      State.select(selection, "selection:changed");
    }
  }

  function syncHighlights() {
    const primarySelectionId = State.getPrimarySelection()?.id || null;
    visuals.forEach((meshes, id) => {
      const selected = primarySelectionId === id || State.getState().runtime.selectedSurface?.id === id;
      meshes.forEach((mesh) => {
        mesh.renderOutline = selected;
        mesh.outlineWidth = 0.04;
        mesh.outlineColor = color3FromHex("#c8a96e");
      });
    });
  }

  function updateMaterialDock() {
    const selection = State.getState().runtime.selectedSurface;
    if (!selection) {
      hideMaterialDock();
      return;
    }
    const config = getMaterialConfig(selection.id, selection.type);
    renderMaterialDock(selection.type, config, {
      onSelectPreset(preset) {
        applyMaterialPreset(selection.id, selection.type, preset);
      },
      onApplyAll() {
        applyMaterialPresetToAll(selection.type, getMaterialConfig(selection.id, selection.type));
      },
      onAdjust(values) {
        adjustMaterial(selection.id, selection.type, values);
      },
    });
  }

  function applyMaterialPreset(surfaceId, type, preset) {
    const changes = {
      presetId: preset.id,
      albedoColor: preset.color,
      roughness: preset.roughness,
      metallic: preset.metallic,
    };
    State.dispatch(type === "floor"
      ? ProjectActions.updateRoomFloorMaterial(surfaceId, changes, { topic: "materials:changed" })
      : {
          type: "UPDATE_MATERIAL",
          surfaceId,
          changes,
          topic: "materials:changed",
        });
    State.runtimePatch((state) => {
      state.runtime.selectedSurface = { id: surfaceId, type };
    }, "surface:selected");
    updateMaterialDock();
  }

  function adjustMaterial(surfaceId, type, values) {
    const current = State.getState().project.materials[surfaceId] || {
      presetId: getMaterialConfig(surfaceId, type).presetId,
      albedoColor: getMaterialConfig(surfaceId, type).color,
      roughness: getMaterialConfig(surfaceId, type).roughness,
      metallic: getMaterialConfig(surfaceId, type).metallic,
    };
    const changes = { ...current, ...values };
    State.dispatch(type === "floor"
      ? ProjectActions.updateRoomFloorMaterial(surfaceId, changes, { topic: "materials:changed" })
      : {
          type: "UPDATE_MATERIAL",
          surfaceId,
          changes,
          topic: "materials:changed",
        });
  }

  function applyMaterialPresetToAll(type, config) {
    State.dispatch({
      type: "APPLY_MATERIAL_TO_ALL",
      surfaceType: type,
      changes: {
        presetId: config.presetId,
        albedoColor: config.albedoColor || config.color,
        roughness: config.roughness,
        metallic: config.metallic,
      },
      topic: "materials:changed",
    });
  }

  function applyLightPreset(preset) {
    let lights = State.getState().project.lights;
    if (preset === "custom" && !lights.length) {
      lights = [{
        id: uid("light"),
        type: "point",
        position: { x: 0, y: 0 },
        height: 2.4,
        color: "#ffd7aa",
        intensity: 50,
        range: 8,
        angle: 45,
      }];
    }
    if (preset === "ambient") {
      lights = [
        { id: uid("light"), type: "point", position: { x: -3.5, y: -2.2 }, height: 2.6, color: "#ffd7aa", intensity: 35, range: 8, angle: 45 },
        { id: uid("light"), type: "point", position: { x: 3.5, y: -2.2 }, height: 2.6, color: "#ffd7aa", intensity: 35, range: 8, angle: 45 },
        { id: uid("light"), type: "point", position: { x: 3.5, y: 2.2 }, height: 2.6, color: "#ffd7aa", intensity: 35, range: 8, angle: 45 },
        { id: uid("light"), type: "point", position: { x: -3.5, y: 2.2 }, height: 2.6, color: "#ffd7aa", intensity: 35, range: 8, angle: 45 },
      ];
    }
    if (preset === "daylight") {
      lights = [
        { id: uid("light"), type: "spot", position: { x: 8, y: -5 }, height: 8, color: "#eef6ff", intensity: 70, range: 18, angle: 50 },
      ];
    }
    if (preset === "spots") {
      lights = [];
      const room = State.getState().project.floorplan.rooms[0];
      if (room) {
        const xs = room.polygon.map((point) => point.x);
        const planYs = room.polygon.map((point) => point.y);
        const xRange = numberRange(xs);
        const yRange = numberRange(planYs);
        if (!xRange || !yRange) return;
        for (let x = xRange.min + 1.2; x < xRange.max; x += 3) {
          for (let planY = yRange.min + 1.2; planY < yRange.max; planY += 3) {
            lights.push({
              id: uid("light"),
              type: "spot",
              position: { x, y: planY },
              height: 2.7,
              color: "#fff3dc",
              intensity: 55,
              range: 9,
              angle: 42,
            });
          }
        }
      }
    }
    State.runtimePatch((state) => {
      state.runtime.activeLightPreset = preset;
      state.runtime.selectedSurface = null;
    }, "lights:runtime");
    State.dispatch({
      type: "SET_LIGHT_PRESET",
      lights,
      topic: "lights:preset",
    });
  }

  function addLight(type) {
    State.runtimePatch((state) => {
      state.runtime.activeLightPreset = "custom";
    }, "lights:runtime");
    const light = {
      id: uid("light"),
      type,
      position: { x: 0, y: 0 },
      height: type === "spot" ? 2.7 : 2.4,
      color: type === "spot" ? "#fff1d7" : "#ffd7aa",
      intensity: 50,
      range: 8,
      angle: 45,
    };
    State.dispatch({
      type: "ADD_LIGHT",
      light,
      topic: "lights:changed",
      recordHistory: true,
    });
    return light;
  }

  function updateLight(id, changes) {
    State.dispatch({
      type: "UPDATE_LIGHT",
      id,
      changes,
      topic: "lights:changed",
    });
  }

  function deleteLight(id) {
    State.dispatch({
      type: "DELETE_LIGHT",
      id,
      topic: "lights:changed",
      recordHistory: true,
    });
  }

  function addFurniture(modelId, position = { x: 0, y: 0 }) {
    const model = getFurnitureModel(modelId) || Object.values(FURNITURE_LIBRARY).flat().find((entry) => entry.id === modelId);
    if (!model) return null;
    const furniture = {
      id: uid("furniture"),
      modelId,
      name: model.name,
      dimensions: { ...model.dimensions },
      position: { x: position.x, y: position.y },
      baseHeight: 0,
      rotation: 0,
      scale: 1,
      color: model.color,
      category: model.category || null,
      shape: model.shape || null,
    };
    State.runtimePatch((state) => {
      state.runtime.placingFurniture = false;
      state.runtime.pendingFurnitureModelId = null;
    }, "ui:furniture");
    State.dispatch({
      type: "ADD_FURNITURE",
      furniture,
      topic: "furniture:changed",
      recordHistory: true,
    });
    return furniture;
  }

  function updateFurniture(id, changes) {
    const current = State.getState().project.furniture.find((item) => item.id === id);
    if (!current) return;
    const nextChanges = { ...changes };
    if (changes.dimensions) {
      nextChanges.dimensions = clampFurnitureDimensions(
        current.modelId,
        { ...current.dimensions, ...changes.dimensions },
      );
    }
    State.dispatch({
      type: "UPDATE_FURNITURE",
      id,
      changes: nextChanges,
      topic: "furniture:changed",
    });
  }

  function duplicateFurniture(id) {
    State.dispatch({
      type: "DUPLICATE_FURNITURE",
      id,
      topic: "furniture:changed",
      recordHistory: true,
    });
  }

  function deleteFurniture(id) {
    State.dispatch({
      type: "DELETE_FURNITURE",
      id,
      topic: "furniture:changed",
      recordHistory: true,
    });
  }

  function setSelectionFromPick(pick) {
    let resolvedPick = pick;
    let metadata = resolvedPick?.pickedMesh?.metadata;
    if (metadata?.type === "ground") {
      const scenePick = scene.pick(scene.pointerX, scene.pointerY, (mesh) => mesh !== ground);
      if (scenePick?.hit && scenePick.pickedMesh?.metadata) {
        resolvedPick = scenePick;
        metadata = resolvedPick.pickedMesh.metadata;
      }
    }
    const pendingModelId = State.getState().runtime.pendingFurnitureModelId;
    const groundPick = scene.pick(scene.pointerX, scene.pointerY, (mesh) => mesh === ground);
    const roomFromGround = findRoomAtPickedPoint(groundPick?.pickedPoint || resolvedPick?.pickedPoint);
    if (pendingModelId && (groundPick?.pickedPoint || resolvedPick?.pickedPoint)) {
      addFurniture(pendingModelId, babylonVectorToPlan(groundPick?.pickedPoint || resolvedPick?.pickedPoint));
      syncHighlights();
      return;
    }
    if (!resolvedPick?.hit || !metadata) {
      if (roomFromGround && !pendingModelId) {
        setViewerSelection({ kind: "room", id: roomFromGround.id }, { id: roomFromGround.id, type: "floor" });
        updateMaterialDock();
        syncHighlights();
        return;
      }
      setViewerSelection(null, null);
      updateMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "ground") {
      if (roomFromGround) {
        setViewerSelection({ kind: "room", id: roomFromGround.id }, { id: roomFromGround.id, type: "floor" });
        updateMaterialDock();
        syncHighlights();
        return;
      }
      setViewerSelection(null, null);
      updateMaterialDock();
      syncHighlights();
      return;
    }

    if (shouldPreferRoomSelection(metadata, resolvedPick, roomFromGround, groundPick)) {
      setViewerSelection({ kind: "room", id: roomFromGround.id }, { id: roomFromGround.id, type: "floor" });
      updateMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "floorZone") {
      setViewerSelection({ kind: "floorZone", id: metadata.id }, { id: metadata.id, type: "floor" });
      updateMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "beam") {
      setViewerSelection({ kind: "beam", id: metadata.id }, null);
      hideMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "wall" || metadata.type === "floor") {
      setViewerSelection(
        metadata.type === "wall" ? { kind: "wall", id: metadata.id } : { kind: "room", id: metadata.id },
        { id: metadata.id, type: metadata.type },
      );
      updateMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "light") {
      setViewerSelection({ kind: "light", id: metadata.id }, null);
      hideMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "furniture") {
      setViewerSelection({ kind: "furniture", id: metadata.id }, null);
      hideMaterialDock();
      syncHighlights();
      return;
    }

    if (metadata.type === "opening") {
      setViewerSelection({ kind: "opening", id: metadata.id }, null);
      hideMaterialDock();
      syncHighlights();
    }
  }

  function finishDrag() {
    if (!dragging) return;
    const activeDrag = dragging;
    const { kind, id, previewPosition, moved } = activeDrag;
    if (!moved || previewPosition == null) {
      cleanupDragSession(activeDrag);
      return;
    }
    if (kind === "light") {
      const current = State.getState().project.lights.find((item) => item.id === id);
      if (!current) {
        cleanupDragSession(activeDrag);
        return;
      }
      if (current.position.x === previewPosition.position.x
        && current.position.y === previewPosition.position.y
        && current.height === previewPosition.height) {
        cleanupDragSession(activeDrag);
        return;
      }
      State.dispatch({
        type: "UPDATE_LIGHT",
        id,
        changes: {
          position: { ...previewPosition.position },
          height: previewPosition.height,
        },
        topic: "lights:changed",
        recordHistory: true,
      });
      cleanupDragSession(activeDrag);
      syncHighlights();
      return;
    }
    if (kind === "furniture") {
      const current = State.getState().project.furniture.find((item) => item.id === id);
      if (!current) {
        cleanupDragSession(activeDrag);
        return;
      }
      if (current.position.x === previewPosition.x && current.position.y === previewPosition.y) {
        cleanupDragSession(activeDrag);
        return;
      }
      State.dispatch(ProjectActions.moveFurniture(id, previewPosition, {
        topic: "furniture:changed",
        recordHistory: true,
      }));
      cleanupDragSession(activeDrag);
      syncHighlights();
      return;
    }
    if (kind === "opening") {
      const current = State.getState().project.floorplan.openings.find((item) => item.id === id);
      if (!current) {
        cleanupDragSession(activeDrag);
        return;
      }
      if (current.position === previewPosition) {
        cleanupDragSession(activeDrag);
        return;
      }
      State.dispatch({
        type: "UPDATE_OPENING",
        id,
        changes: {
          wallId: current.wallId,
          position: previewPosition,
        },
        positionClamp: "drag",
        topic: "openings:changed",
        recordHistory: true,
      });
      cleanupDragSession(activeDrag);
      syncHighlights();
    }
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (roamState.active || State.getState().runtime.pendingFurnitureModelId) return;
    const pointerPoint = getPointerCanvasPoint(event);
    if (!pointerPoint) return;
    const pick = scene.pick(pointerPoint.x, pointerPoint.y, (mesh) => (
      mesh.metadata?.type === "furniture" || mesh.metadata?.type === "light" || mesh.metadata?.type === "opening"
    ));
    const metadata = pick?.pickedMesh?.metadata;
    if (!pick?.hit || !metadata) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    setSelectionFromPick(pick);
    dragging = createDragSession(
      metadata.type,
      metadata.id,
      pick.pickedMesh,
      pick.pickedPoint || pick.pickedMesh.position,
      event.pointerId,
    );
    camera.detachControl(canvas);
    setDragPointerCapture(dragging.pointerId);
  }, { capture: true });

  canvas.addEventListener("pointerup", () => {
    finishDrag();
  }, { capture: true });

  scene.onPointerObservable.add((pointerInfo) => {
    if (roamState.active) return;
    const pick = pointerInfo.pickInfo;
    if (pointerInfo.type === BABYLON.PointerEventTypes.POINTERDOWN) {
      const metadata = pick?.pickedMesh?.metadata;
      const pendingModelId = State.getState().runtime.pendingFurnitureModelId;
      if (!pendingModelId && (metadata?.type === "light" || metadata?.type === "furniture" || metadata?.type === "opening")) {
        pointerInfo.event?.preventDefault?.();
        camera.detachControl(canvas);
      }
      setSelectionFromPick(pick);
      if (!pendingModelId && (metadata?.type === "light" || metadata?.type === "furniture" || metadata?.type === "opening")) {
        const pickedMesh = pick.pickedMesh;
        const pickedPoint = pick.pickedPoint || pickedMesh?.position || null;
        dragging = createDragSession(
          metadata.type,
          metadata.id,
          pickedMesh,
          pickedPoint,
          pointerInfo.event?.pointerId,
        );
        setDragPointerCapture(dragging.pointerId);
      }
      return;
    }
    if (pointerInfo.type === BABYLON.PointerEventTypes.POINTERUP) {
      finishDrag();
      return;
    }
    if (pointerInfo.type === BABYLON.PointerEventTypes.POINTERMOVE && dragging) {
      const pointerPoint = getPointerCanvasPoint(pointerInfo.event);
      const planePoint = pointerPoint
        ? getDragPlanePoint(dragging, pointerPoint.x, pointerPoint.y)
        : getDragPlanePoint(dragging);
      if (!planePoint) return;
      dragging.previewPosition = getDragPreviewPosition(dragging, planePoint);
      dragging.moved = true;
      syncDragPreview(dragging, dragging.previewPosition);
    }
  });

  canvas.addEventListener("pointercancel", () => {
    cancelDrag();
  });

  canvas.addEventListener("lostpointercapture", () => {
    cancelDrag();
  });

  window.addEventListener("blur", () => {
    cancelDrag();
  });

  canvas.addEventListener("dblclick", (event) => {
    if (roamState.active) return;
    const rect = canvas.getBoundingClientRect();
    const pick = getRoomPickAt(event.clientX - rect.left, event.clientY - rect.top);
    if (!pick.room) return;
    const point = pick.groundPick?.pickedPoint || pick.topPick?.pickedPoint;
    if (!point) return;
    if (!enterRoamAtPoint(point, pick.room.id)) return;
    requestRoamPointerLock();
  });

  document.addEventListener("pointerlockchange", () => {
    if (!roamState.active) return;
    if (document.pointerLockElement === canvas) return;
    exitRoam();
  });

  roamExitButton.addEventListener("click", () => {
    exitRoam();
  });

  engine.runRenderLoop(() => {
    scene.render();
  });

  window.addEventListener("resize", () => engine.resize());

  function resetCamera() {
    if (roamState.active) {
      exitRoam();
    }
    camera.alpha = DEFAULT_ORBIT_ALPHA;
    camera.beta = 1.05;
    camera.radius = 14;
    focusCameraToPlan();
  }

  document.getElementById("camera-home-btn").addEventListener("click", resetCamera);
  document.getElementById("reset-camera-btn").addEventListener("click", resetCamera);

  rebuildSceneGeometry({ focusCamera: true });
  State.subscribe("scene:diff", reconcileSceneDiff);
  State.subscribe("selection:changed", syncHighlights);

  return {
    applyLightPreset,
    addLight,
    updateLight,
    deleteLight,
    addFurniture,
    updateFurniture,
    duplicateFurniture,
    deleteFurniture,
    updateMaterial(surfaceId, type, changes) {
      State.dispatch(type === "floor"
        ? ProjectActions.updateRoomFloorMaterial(surfaceId, changes, { topic: "materials:changed" })
        : {
            type: "UPDATE_MATERIAL",
            surfaceId,
            changes: { ...changes },
            topic: "materials:changed",
          });
    },
    exitRoam,
    isRoaming() {
      return roamState.active;
    },
    getDebugState() {
      const activeCamera = scene.activeCamera;
      const position = activeCamera?.position;
      const ceilings = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "ceiling")
        .map((mesh) => ({
          id: mesh.metadata.id,
          height: mesh.metadata.height,
          isPickable: mesh.isPickable,
        }));
      const walls = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "wall")
        .map((mesh) => ({
          id: mesh.metadata.id,
          uniqueId: mesh.uniqueId,
          metadataType: mesh.metadata.type,
          metadataId: mesh.metadata.id,
          sourceColorHex: mesh.metadata.sourceColorHex || null,
          metadataColor: mesh.metadata.color || null,
          materialColor: color3ToHex(mesh.material?.albedoColor),
          materialSource: mesh.metadata.materialSource || null,
        }));
      const beams = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "beam")
        .map((mesh) => ({
          id: mesh.metadata.id,
          uniqueId: mesh.uniqueId,
          sourceColorHex: mesh.metadata.sourceColorHex || null,
          metadataColor: mesh.metadata.color || null,
          materialColor: color3ToHex(mesh.material?.albedoColor),
          width: mesh.metadata.width,
          height: mesh.metadata.height,
          baseHeight: mesh.metadata.baseHeight,
          roomId: mesh.metadata.roomId,
          structuralHeight: mesh.metadata.structuralHeight,
          isPickable: mesh.isPickable,
          metadataType: mesh.metadata.type,
          metadataId: mesh.metadata.id,
          position: {
            x: mesh.position.x,
            y: mesh.position.y,
            z: mesh.position.z,
          },
        }));
      const openings = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "opening")
        .map((mesh) => ({
          id: mesh.metadata.id,
          uniqueId: mesh.uniqueId,
          metadataType: mesh.metadata.type,
          metadataId: mesh.metadata.id,
          wallId: mesh.metadata.wallId,
          positionRatio: mesh.metadata.position,
          width: mesh.metadata.width,
          height: mesh.metadata.height,
          baseHeight: mesh.metadata.baseHeight,
          sourceColorHex: mesh.metadata.sourceColorHex || null,
          metadataColor: mesh.metadata.color || null,
          materialColor: color3ToHex(mesh.material?.albedoColor),
          position: {
            x: mesh.position.x,
            y: mesh.position.y,
            z: mesh.position.z,
          },
        }));
      const floorZones = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "floorZone")
        .map((mesh) => ({
          id: mesh.metadata.id,
          metadataType: mesh.metadata.type,
          metadataId: mesh.metadata.id,
          roomId: mesh.metadata.roomId,
          name: mesh.metadata.name,
          floorMaterialId: mesh.metadata.floorMaterialId,
          materialColor: color3ToHex(mesh.material?.albedoColor),
          isPickable: mesh.isPickable,
          positionY: mesh.getVerticesData(BABYLON.VertexBuffer.PositionKind)?.[1] ?? null,
        }));
      const furniture = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "furniture")
        .map((mesh) => ({
          id: mesh.metadata.id,
          uniqueId: mesh.uniqueId,
          metadataType: mesh.metadata.type,
          metadataId: mesh.metadata.id,
        }));
      const lightMarkers = scene.meshes
        .filter((mesh) => mesh.metadata?.type === "light")
        .map((mesh) => ({
          id: mesh.metadata.id,
          uniqueId: mesh.uniqueId,
          metadataType: mesh.metadata.type,
          metadataId: mesh.metadata.id,
          materialColor: color3ToHex(mesh.material?.emissiveColor),
          position: {
            x: mesh.position.x,
            y: mesh.position.y,
            z: mesh.position.z,
          },
        }));
      const primarySelection = State.getPrimarySelection();
      const selectedSurface = State.getState().runtime.selectedSurface;
      return {
        activeCamera: activeCamera?.name || null,
        fpPosition: position ? { x: position.x, y: position.y, z: position.z } : null,
        geometryRebuildCount,
        primarySelection: primarySelection ? { ...primarySelection } : null,
        selectedSurface: selectedSurface ? { ...selectedSurface } : null,
        walls: {
          count: walls.length,
          meshes: walls,
        },
        ceilings: {
          count: ceilings.length,
          rooms: ceilings,
        },
        beams: {
          count: beams.length,
          meshes: beams,
        },
        openings: {
          count: openings.length,
          meshes: openings,
        },
        floorZones: {
          count: floorZones.length,
          meshes: floorZones,
        },
        furniture: {
          count: furniture.length,
          meshes: furniture,
        },
        lightMarkers: {
          count: lightMarkers.length,
          meshes: lightMarkers,
        },
        orbitCamera: {
          lowerBetaLimit: camera.lowerBetaLimit,
          upperBetaLimit: camera.upperBetaLimit,
          lowerRadiusLimit: camera.lowerRadiusLimit,
          upperRadiusLimit: camera.upperRadiusLimit,
          panningSensibility: camera.panningSensibility,
        },
        isRoaming: roamState.active,
        pointerLocked: document.pointerLockElement === canvas,
        roamRoomId: roamState.roomId,
      };
    },
    rebuildSceneGeometry,
    exportScreenshotDataUrl() {
      return canvas.toDataURL("image/png");
    },
    showPerformanceToast() {
      createToast("已自动优化性能");
    },
  };
}
