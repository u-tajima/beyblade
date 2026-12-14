import rawBottomParts from './parts_bottom.json';
import rawMidParts from './parts_mid.json';
import rawTopParts from './parts_top.json';
import type {
  BeyId,
  BeyLoadout,
  BottomPart,
  MidPart,
  TopPart,
} from '../physics/types';

export const TOP_PARTS: readonly TopPart[] = rawTopParts as TopPart[];
export const MID_PARTS: readonly MidPart[] = rawMidParts as MidPart[];
export const BOTTOM_PARTS: readonly BottomPart[] =
  rawBottomParts as BottomPart[];

export interface LoadoutSelection {
  topId: string;
  midId: string;
  bottomId: string;
}

export function getTopPart(id: string): TopPart {
  return TOP_PARTS.find((p) => p.id === id) ?? TOP_PARTS[0];
}

export function getMidPart(id: string): MidPart {
  return MID_PARTS.find((p) => p.id === id) ?? MID_PARTS[0];
}

export function getBottomPart(id: string): BottomPart {
  return BOTTOM_PARTS.find((p) => p.id === id) ?? BOTTOM_PARTS[0];
}

export function resolveLoadout(selection: LoadoutSelection): BeyLoadout {
  return {
    top: getTopPart(selection.topId),
    mid: getMidPart(selection.midId),
    bottom: getBottomPart(selection.bottomId),
  };
}

export const CPU_RIVAL_PRESETS: readonly LoadoutSelection[] = [
  {
    topId: 'top_titan',
    midId: 'mid_std_ring',
    bottomId: 'bottom_sharp_bearing',
  },
  {
    topId: 'top_valkyrie',
    midId: 'mid_ultra_low',
    bottomId: 'bottom_rush_gear',
  },
  {
    topId: 'top_cerberus',
    midId: 'mid_low_spring',
    bottomId: 'bottom_wide_anchor',
  },
  {
    topId: 'top_phoenix',
    midId: 'mid_heavy_guard',
    bottomId: 'bottom_ball_eternal',
  },
  {
    topId: 'top_aegis',
    midId: 'mid_high_wing',
    bottomId: 'bottom_wide_anchor',
  },
];

export function getCpuRivalSelection(index: number): LoadoutSelection {
  const safeIdx =
    ((index % CPU_RIVAL_PRESETS.length) + CPU_RIVAL_PRESETS.length) %
    CPU_RIVAL_PRESETS.length;
  return { ...CPU_RIVAL_PRESETS[safeIdx] };
}

export function getDefaultSelection(id: BeyId): LoadoutSelection {
  if (id === 'player') {
    return {
      topId: 'top_drake',
      midId: 'mid_low_spring',
      bottomId: 'bottom_flat_mode',
    };
  }
  return getCpuRivalSelection(0);
}

export function getAllPartModelPaths(): string[] {
  return [
    ...TOP_PARTS.map((p) => p.modelPath),
    ...MID_PARTS.map((p) => p.modelPath),
    ...BOTTOM_PARTS.map((p) => p.modelPath),
  ];
}
