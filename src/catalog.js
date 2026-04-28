export const LIGHT_TYPES = [
  { id: "point", name: "点光源" },
  { id: "spot", name: "射灯" },
];

function createDimensionConfig(defaultValue, min, max) {
  return { default: defaultValue, min, max };
}

function createFurnitureModel({
  id,
  name,
  category,
  width,
  depth,
  height,
  widthRange,
  depthRange,
  heightRange,
  color,
  shape,
}) {
  return {
    id,
    name,
    category,
    dimensions: { width, depth, height },
    dimensionBounds: {
      width: createDimensionConfig(width, ...widthRange),
      depth: createDimensionConfig(depth, ...depthRange),
      height: createDimensionConfig(height, ...heightRange),
    },
    color,
    shape,
  };
}

export const FURNITURE_LIBRARY = {
  sofa: [
    createFurnitureModel({
      id: "sofa-l",
      name: "L 型沙发",
      category: "sofa",
      width: 2.4,
      depth: 0.95,
      height: 0.8,
      widthRange: [1.8, 3.4],
      depthRange: [0.8, 1.2],
      heightRange: [0.7, 1.05],
      color: "#8a7767",
      shape: "sofa",
    }),
    createFurnitureModel({
      id: "sofa-compact",
      name: "双人沙发",
      category: "sofa",
      width: 1.7,
      depth: 0.88,
      height: 0.8,
      widthRange: [1.2, 2.4],
      depthRange: [0.75, 1.05],
      heightRange: [0.7, 1],
      color: "#74695d",
      shape: "sofa",
    }),
  ],
  table: [
    createFurnitureModel({
      id: "table-dining",
      name: "餐桌",
      category: "table",
      width: 1.6,
      depth: 0.82,
      height: 0.76,
      widthRange: [1.2, 2.4],
      depthRange: [0.7, 1.1],
      heightRange: [0.68, 0.82],
      color: "#6e5740",
      shape: "table",
    }),
    createFurnitureModel({
      id: "table-coffee",
      name: "茶几",
      category: "table",
      width: 1.1,
      depth: 0.58,
      height: 0.42,
      widthRange: [0.7, 1.5],
      depthRange: [0.4, 0.9],
      heightRange: [0.3, 0.55],
      color: "#54463b",
      shape: "table",
    }),
  ],
  bed: [
    createFurnitureModel({
      id: "bed-queen",
      name: "双人床",
      category: "bed",
      width: 1.8,
      depth: 2,
      height: 0.46,
      widthRange: [1.4, 2.2],
      depthRange: [1.8, 2.3],
      heightRange: [0.3, 0.7],
      color: "#6c747b",
      shape: "bed",
    }),
  ],
  chair: [
    createFurnitureModel({
      id: "chair-dining",
      name: "餐椅",
      category: "chair",
      width: 0.52,
      depth: 0.52,
      height: 0.88,
      widthRange: [0.42, 0.7],
      depthRange: [0.42, 0.7],
      heightRange: [0.75, 1.05],
      color: "#5d4d40",
      shape: "chair",
    }),
  ],
  cabinet: [
    createFurnitureModel({
      id: "cabinet-low",
      name: "矮柜",
      category: "cabinet",
      width: 1.6,
      depth: 0.42,
      height: 0.78,
      widthRange: [1, 2.2],
      depthRange: [0.3, 0.7],
      heightRange: [0.6, 1.2],
      color: "#4f5258",
      shape: "cabinet",
    }),
  ],
  component: [
    createFurnitureModel({
      id: "component-door-single",
      name: "单开门",
      category: "component",
      width: 0.9,
      depth: 0.12,
      height: 2.1,
      widthRange: [0.6, 1.2],
      depthRange: [0.08, 0.2],
      heightRange: [1.8, 2.4],
      color: "#9a6b45",
      shape: "component-door",
    }),
    createFurnitureModel({
      id: "component-window-fixed",
      name: "固定窗",
      category: "component",
      width: 1.2,
      depth: 0.1,
      height: 1.2,
      widthRange: [0.6, 2.4],
      depthRange: [0.06, 0.18],
      heightRange: [0.6, 1.8],
      color: "#7fb5c8",
      shape: "component-window",
    }),
  ],
};

export const FURNITURE_CATEGORIES = [
  { id: "sofa", name: "沙发" },
  { id: "bed", name: "床" },
  { id: "table", name: "桌" },
  { id: "chair", name: "椅" },
  { id: "cabinet", name: "柜" },
  { id: "component", name: "构件" },
];

const FURNITURE_MODEL_INDEX = new Map(
  Object.values(FURNITURE_LIBRARY)
    .flat()
    .map((model) => [model.id, model]),
);

function clampDimension(value, bounds) {
  if (!Number.isFinite(value)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, value));
}

export function getFurnitureModel(modelId) {
  return FURNITURE_MODEL_INDEX.get(modelId) || null;
}

export function clampFurnitureDimensions(modelId, dimensions) {
  const model = getFurnitureModel(modelId);
  if (!model) return { ...dimensions };
  return {
    width: clampDimension(dimensions.width, model.dimensionBounds.width),
    depth: clampDimension(dimensions.depth, model.dimensionBounds.depth),
    height: clampDimension(dimensions.height, model.dimensionBounds.height),
  };
}
