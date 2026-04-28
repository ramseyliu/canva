export function planToBabylonComponents(point, height = 0) {
  return {
    x: Number.isFinite(point?.x) ? point.x : 0,
    y: Number.isFinite(height) ? height : 0,
    z: Number.isFinite(point?.y) ? point.y : 0,
  };
}

export function planToBabylonVector3(BABYLON, point, height = 0) {
  const components = planToBabylonComponents(point, height);
  return new BABYLON.Vector3(components.x, components.y, components.z);
}

export function babylonVectorToPlan(vector) {
  return {
    x: Number.isFinite(vector?.x) ? vector.x : 0,
    y: Number.isFinite(vector?.z) ? vector.z : 0,
  };
}

export function babylonVectorToPlanWithHeight(vector) {
  return {
    x: Number.isFinite(vector?.x) ? vector.x : 0,
    y: Number.isFinite(vector?.z) ? vector.z : 0,
    height: Number.isFinite(vector?.y) ? vector.y : 0,
  };
}

export function furnitureToBabylonVector3(BABYLON, item) {
  const baseHeight = Number.isFinite(item?.baseHeight) ? item.baseHeight : 0;
  const objectHeight = Number.isFinite(item?.dimensions?.height) ? item.dimensions.height : 0;
  return planToBabylonVector3(BABYLON, item?.position, baseHeight + objectHeight / 2);
}

export function lightToBabylonVector3(BABYLON, light) {
  return planToBabylonVector3(BABYLON, light?.position, light?.height);
}

export function babylonVectorToLightPosition(vector) {
  const point = babylonVectorToPlanWithHeight(vector);
  return {
    position: { x: point.x, y: point.y },
    height: point.height,
  };
}

export function planAngleToBabylonYaw(angle) {
  return -angle;
}

export function planSegmentToBabylonYaw(start, end) {
  return planAngleToBabylonYaw(Math.atan2(end.y - start.y, end.x - start.x));
}

export function camera3DTargetToBabylonVector3(BABYLON, target) {
  return planToBabylonVector3(BABYLON, target, target?.height);
}

export function babylonVectorToCamera3DTarget(vector) {
  const point = babylonVectorToPlanWithHeight(vector);
  return {
    x: point.x,
    y: point.y,
    height: point.height,
  };
}
