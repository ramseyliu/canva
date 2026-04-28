import { CURRENT_PROJECT_SCHEMA_VERSION, SCENE_RUNTIME_UNITS } from "./storage.js";
import { uid } from "./utils.js";

export function createEmptyPlan(name = "新户型") {
  return {
    version: CURRENT_PROJECT_SCHEMA_VERSION,
    metadata: {
      id: uid("scene"),
      name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      units: SCENE_RUNTIME_UNITS,
    },
    floorplan: {
      walls: [],
      beams: [],
      openings: [],
      rooms: [],
      floorZones: [],
      ceiling: {
        rooms: {},
      },
    },
    materials: {},
    furniture: [],
    lights: [],
    camera3D: {
      alpha: -Math.PI / 2,
      beta: 1.05,
      radius: 14,
      target: { x: 0, y: 0, height: 0 },
    },
    view2d: {
      zoom: 1,
      pan: { x: 0, y: 0 },
    },
    selection: null,
  };
}

export function createSamplePlan() {
  const plan = createEmptyPlan("示例户型");
  const corners = [
    { x: 0, y: 0 },
    { x: 8.4, y: 0 },
    { x: 8.4, y: 5.2 },
    { x: 0, y: 5.2 },
  ];

  const walls = corners.map((start, index) => {
    const end = corners[(index + 1) % corners.length];
    return {
      id: uid("wall"),
      start,
      end,
      thickness: 0.24,
      height: 2.8,
    };
  });

  plan.floorplan.walls = walls;
  plan.floorplan.rooms = [
    {
      id: uid("room"),
      name: "客厅",
      polygon: corners,
      area: 43.68,
      structuralHeight: 3,
      finishedHeight: 3,
    },
  ];
  return plan;
}
