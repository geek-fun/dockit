export type IndicatorRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type EdgeSpringState = {
  pos: number;
  vel: number;
};

export type AxisDirection = -1 | 0 | 1;

export type LiquidIndicatorState = {
  left: EdgeSpringState;
  right: EdgeSpringState;
  top: EdgeSpringState;
  bottom: EdgeSpringState;
  dirX: AxisDirection;
  dirY: AxisDirection;
};

export type LiquidSpringConfig = {
  leadStiffness: number;
  leadDamping: number;
  trailStiffness: number;
  trailDamping: number;
  balancedStiffness: number;
  balancedDamping: number;
  positionEpsilon: number;
  velocityEpsilon: number;
  jellyIntensity: number;
};

export type LiquidFrame = {
  rect: IndicatorRect;
  scaleX: number;
  scaleY: number;
  settled: boolean;
};

export const DEFAULT_LIQUID_SPRING: LiquidSpringConfig = {
  leadStiffness: 490,
  leadDamping: 29,
  trailStiffness: 260,
  trailDamping: 26,
  balancedStiffness: 380,
  balancedDamping: 28,
  positionEpsilon: 0.15,
  velocityEpsilon: 0.6,
  jellyIntensity: 1,
};

const MAX_FRAME_DT = 0.032;
const MAX_SUBSTEP_DT = 0.008;
const MIN_SPAN_PX = 2;
const DIRECTION_DEADZONE_PX = 0.5;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const resolveDirection = (
  currentStart: number,
  currentEnd: number,
  targetStart: number,
  targetEnd: number,
): AxisDirection => {
  const deltaCenter = (targetStart + targetEnd) / 2 - (currentStart + currentEnd) / 2;
  if (deltaCenter > DIRECTION_DEADZONE_PX) return 1;
  if (deltaCenter < -DIRECTION_DEADZONE_PX) return -1;
  return 0;
};

export const snapLiquidState = (rect: IndicatorRect): LiquidIndicatorState => ({
  left: { pos: rect.left, vel: 0 },
  right: { pos: rect.left + rect.width, vel: 0 },
  top: { pos: rect.top, vel: 0 },
  bottom: { pos: rect.top + rect.height, vel: 0 },
  dirX: 0,
  dirY: 0,
});

export const retargetLiquidState = (
  state: LiquidIndicatorState,
  target: IndicatorRect,
): LiquidIndicatorState => ({
  ...state,
  dirX: resolveDirection(state.left.pos, state.right.pos, target.left, target.left + target.width),
  dirY: resolveDirection(state.top.pos, state.bottom.pos, target.top, target.top + target.height),
});

const stepEdge = (
  edge: EdgeSpringState,
  target: number,
  stiffness: number,
  damping: number,
  h: number,
): EdgeSpringState => {
  const force = -stiffness * (edge.pos - target) - damping * edge.vel;
  const vel = edge.vel + force * h;
  const pos = edge.pos + vel * h;
  return { pos, vel };
};

const resolveEdgeParams = (
  dir: AxisDirection,
  isStart: boolean,
  config: LiquidSpringConfig,
): readonly [number, number] => {
  if (dir === 0) return [config.balancedStiffness, config.balancedDamping];
  const isLead = (dir === 1 && !isStart) || (dir === -1 && isStart);
  return isLead
    ? [config.leadStiffness, config.leadDamping]
    : [config.trailStiffness, config.trailDamping];
};

export const isLiquidSettled = (
  state: LiquidIndicatorState,
  target: IndicatorRect,
  config: LiquidSpringConfig = DEFAULT_LIQUID_SPRING,
): boolean => {
  const targetRight = target.left + target.width;
  const targetBottom = target.top + target.height;
  return (
    Math.abs(state.left.pos - target.left) <= config.positionEpsilon &&
    Math.abs(state.right.pos - targetRight) <= config.positionEpsilon &&
    Math.abs(state.top.pos - target.top) <= config.positionEpsilon &&
    Math.abs(state.bottom.pos - targetBottom) <= config.positionEpsilon &&
    Math.abs(state.left.vel) <= config.velocityEpsilon &&
    Math.abs(state.right.vel) <= config.velocityEpsilon &&
    Math.abs(state.top.vel) <= config.velocityEpsilon &&
    Math.abs(state.bottom.vel) <= config.velocityEpsilon
  );
};

export const computeJellyScale = (
  state: LiquidIndicatorState,
  jellyIntensity: number,
): { scaleX: number; scaleY: number } => {
  if (jellyIntensity <= 0) return { scaleX: 1, scaleY: 1 };

  const vx = (state.left.vel + state.right.vel) / 2;
  const vy = (state.top.vel + state.bottom.vel) / 2;
  const speedX = Math.abs(vx);
  const speedY = Math.abs(vy);

  if (speedX < 8 && speedY < 8) return { scaleX: 1, scaleY: 1 };

  if (speedX >= speedY) {
    const expandX = state.right.vel - state.left.vel;
    const slim = Math.min(0.09, speedX / 7500);
    const puff = Math.min(0.045, Math.max(0, -expandX) / 9500);
    return {
      scaleX: 1,
      scaleY: clamp(1 + (puff - slim) * jellyIntensity, 0.9, 1.045),
    };
  }

  const expandY = state.bottom.vel - state.top.vel;
  const slim = Math.min(0.09, speedY / 7500);
  const puff = Math.min(0.045, Math.max(0, -expandY) / 9500);
  return {
    scaleX: clamp(1 + (puff - slim) * jellyIntensity, 0.9, 1.045),
    scaleY: 1,
  };
};

export const stateToIndicatorRect = (state: LiquidIndicatorState): IndicatorRect => {
  const left = Math.min(state.left.pos, state.right.pos - MIN_SPAN_PX);
  const right = Math.max(state.right.pos, left + MIN_SPAN_PX);
  const top = Math.min(state.top.pos, state.bottom.pos - MIN_SPAN_PX);
  const bottom = Math.max(state.bottom.pos, top + MIN_SPAN_PX);
  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
};

export const stepLiquidIndicator = (
  state: LiquidIndicatorState,
  target: IndicatorRect,
  dtSeconds: number,
  config: LiquidSpringConfig = DEFAULT_LIQUID_SPRING,
): { state: LiquidIndicatorState; frame: LiquidFrame } => {
  const clampedDt = clamp(dtSeconds, 0.001, MAX_FRAME_DT);
  const steps = Math.max(1, Math.ceil(clampedDt / MAX_SUBSTEP_DT));
  const h = clampedDt / steps;

  const [leftK, leftD] = resolveEdgeParams(state.dirX, true, config);
  const [rightK, rightD] = resolveEdgeParams(state.dirX, false, config);
  const [topK, topD] = resolveEdgeParams(state.dirY, true, config);
  const [bottomK, bottomD] = resolveEdgeParams(state.dirY, false, config);

  const targetRight = target.left + target.width;
  const targetBottom = target.top + target.height;

  type EdgeQuad = {
    left: EdgeSpringState;
    right: EdgeSpringState;
    top: EdgeSpringState;
    bottom: EdgeSpringState;
  };

  const stepped = Array.from({ length: steps }).reduce<EdgeQuad>(
    acc => ({
      left: stepEdge(acc.left, target.left, leftK, leftD, h),
      right: stepEdge(acc.right, targetRight, rightK, rightD, h),
      top: stepEdge(acc.top, target.top, topK, topD, h),
      bottom: stepEdge(acc.bottom, targetBottom, bottomK, bottomD, h),
    }),
    { left: state.left, right: state.right, top: state.top, bottom: state.bottom },
  );

  const nextState: LiquidIndicatorState = {
    ...stepped,
    dirX: state.dirX,
    dirY: state.dirY,
  };

  if (isLiquidSettled(nextState, target, config)) {
    const settledState = snapLiquidState(target);
    return {
      state: settledState,
      frame: {
        rect: target,
        scaleX: 1,
        scaleY: 1,
        settled: true,
      },
    };
  }

  const { scaleX, scaleY } = computeJellyScale(nextState, config.jellyIntensity);
  return {
    state: nextState,
    frame: {
      rect: stateToIndicatorRect(nextState),
      scaleX,
      scaleY,
      settled: false,
    },
  };
};
