import rawBottomParts from './parts_bottom.json';
import rawMidParts from './parts_mid.json';
import rawTopParts from './parts_top.json';
import type {
  BeyId,
  BeyLoadout,
  BottomPart,
  MidPart,
  PartRarity,
  TopPart,
} from '../physics/types';

export const TOP_PARTS: readonly TopPart[] = rawTopParts as TopPart[];
export const MID_PARTS: readonly MidPart[] = rawMidParts as MidPart[];
export const BOTTOM_PARTS: readonly BottomPart[] =
  rawBottomParts as BottomPart[];

export type PartCategory = 'top' | 'mid' | 'bottom';

export interface CatalogPartMeta {
  readonly id: string;
  readonly category: PartCategory;
  readonly rarity: PartRarity;
  readonly title: string;
  readonly sub: string;
  readonly accent: string;
  readonly modelPath: string;
  readonly thumbPath: string;
}

export function getPartThumbUrl(partId: string): string {
  return `${import.meta.env.BASE_URL}thumbs/${partId}.png`;
}

export function getGachaVideoUrl(rarity: PartRarity): string {
  const tier = rarity === 'SSR' ? 'ssr' : rarity === 'SR' ? 'sr' : 'std';
  return `${import.meta.env.BASE_URL}videos/gacha_${tier}.mp4`;
}

export const PART_DISPLAY_META: Record<
  string,
  { title: string; sub: string; accent: string }
> = {
  // TOP (11種)
  top_drake: { title: 'DRAKE', sub: '3枚アッパー', accent: '#38bdf8' },
  top_titan: { title: 'TITAN', sub: '5枚スマッシュ', accent: '#f43f5e' },
  top_aegis: { title: 'AEGIS', sub: '12枚円環防御', accent: '#10b981' },
  top_valkyrie: { title: 'VALKYRIE', sub: '4枚二段連撃', accent: '#e11d48' },
  top_phoenix: { title: 'PHOENIX', sub: '6枚高慣性翼', accent: '#f97316' },
  top_cerberus: { title: 'CERBERUS', sub: '2枚超重打撃', accent: '#22c55e' },
  top_leviathan: { title: 'LEVIATHAN', sub: '3枚渦流アッパー', accent: '#06b6d4' },
  top_garuda: { title: 'GARUDA', sub: '8枚連装持久翼', accent: '#eab308' },
  top_behemoth: { title: 'BEHEMOTH', sub: '4枚超重ハンマー', accent: '#ea580c' },
  top_chronos: { title: 'CHRONOS-X', sub: '6枚時空ギア極', accent: '#fbbf24' },
  top_bahamut: { title: 'BAHAMUT-Z', sub: '3枚竜神超強打', accent: '#c084fc' },
  // MID (8種)
  mid_low_spring: { title: '低 60', sub: '反撃カウンター', accent: '#38bdf8' },
  mid_std_ring: { title: '中 70・持久', sub: '鉄壁ガード', accent: '#10b981' },
  mid_ultra_low: { title: '超低 55', sub: 'ターボ加速', accent: '#f43f5e' },
  mid_heavy_guard: { title: '重 75・重量', sub: '鉄壁ガード', accent: '#a855f7' },
  mid_high_wing: { title: '超高 85', sub: '巨大刃展開', accent: '#f97316' },
  mid_turbo_65: { title: '低 65・爆速', sub: 'ターボ加速', accent: '#06b6d4' },
  mid_aegis_80: { title: '高 80・聖盾', sub: '鉄壁ガード', accent: '#eab308' },
  mid_omega_72: { title: '極 72・オメガ', sub: '反撃カウンター', accent: '#fbbf24' },
  // BOT (8種)
  bottom_flat_mode: { title: 'WIDE FLAT', sub: '太軸・動き回る', accent: '#38bdf8' },
  bottom_sharp_bearing: { title: 'METAL NEEDLE', sub: '細メタル・安定', accent: '#10b981' },
  bottom_wide_anchor: { title: 'RUBBER DEF', sub: 'ラバー・滑りにくい', accent: '#f97316' },
  bottom_rush_gear: { title: 'RUBBER FLAT', sub: '太ラバー・高密着', accent: '#e11d48' },
  bottom_ball_eternal: { title: 'POM BALL', sub: '細球・究極持久', accent: '#f59e0b' },
  bottom_spike_metal: { title: 'METAL SPIKE', sub: '極細メタル・超持久', accent: '#06b6d4' },
  bottom_xtreme_rubber: { title: 'X-RUBBER', sub: '極太ラバー・超機動', accent: '#ef4444' },
  bottom_bearing_gold: { title: 'GOLD BEARING', sub: '黄金軸・伝説持久', accent: '#fbbf24' },
};

export const ALL_CATALOG_PARTS: readonly CatalogPartMeta[] = [
  ...TOP_PARTS.map((p): CatalogPartMeta => {
    const m = PART_DISPLAY_META[p.id] ?? { title: p.name, sub: '', accent: '#94a3b8' };
    return {
      id: p.id,
      category: 'top',
      rarity: p.rarity,
      title: m.title,
      sub: m.sub,
      accent: m.accent,
      modelPath: p.modelPath,
      thumbPath: getPartThumbUrl(p.id),
    };
  }),
  ...MID_PARTS.map((p): CatalogPartMeta => {
    const m = PART_DISPLAY_META[p.id] ?? { title: p.name, sub: '', accent: '#94a3b8' };
    return {
      id: p.id,
      category: 'mid',
      rarity: p.rarity,
      title: m.title,
      sub: m.sub,
      accent: m.accent,
      modelPath: p.modelPath,
      thumbPath: getPartThumbUrl(p.id),
    };
  }),
  ...BOTTOM_PARTS.map((p): CatalogPartMeta => {
    const m = PART_DISPLAY_META[p.id] ?? { title: p.name, sub: '', accent: '#94a3b8' };
    return {
      id: p.id,
      category: 'bottom',
      rarity: p.rarity,
      title: m.title,
      sub: m.sub,
      accent: m.accent,
      modelPath: p.modelPath,
      thumbPath: getPartThumbUrl(p.id),
    };
  }),
];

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
    topId: 'top_leviathan',
    midId: 'mid_turbo_65',
    bottomId: 'bottom_xtreme_rubber',
  },
  {
    topId: 'top_behemoth',
    midId: 'mid_aegis_80',
    bottomId: 'bottom_wide_anchor',
  },
  {
    topId: 'top_garuda',
    midId: 'mid_heavy_guard',
    bottomId: 'bottom_spike_metal',
  },
  {
    topId: 'top_chronos',
    midId: 'mid_omega_72',
    bottomId: 'bottom_bearing_gold',
  },
  {
    topId: 'top_bahamut',
    midId: 'mid_high_wing',
    bottomId: 'bottom_xtreme_rubber',
  },
];

export interface CpuRivalProfile {
  readonly id: string;
  readonly handle: string;
  readonly rank: string;
  readonly rating: number;
  readonly styleLabel: string;
  readonly loadout: LoadoutSelection;
}

export const CPU_RIVAL_PROFILES: readonly CpuRivalProfile[] = [
  {
    id: 'rival_kai',
    handle: 'KAI_STRIKER',
    rank: 'RANK B',
    rating: 1185,
    styleLabel: 'バランス・標準',
    loadout: CPU_RIVAL_PRESETS[0],
  },
  {
    id: 'rival_ren',
    handle: 'REN_VORTEX',
    rank: 'RANK B+',
    rating: 1265,
    styleLabel: '超低重心・速攻',
    loadout: CPU_RIVAL_PRESETS[1],
  },
  {
    id: 'rival_sora',
    handle: 'SORA_ZERO',
    rank: 'RANK A',
    rating: 1380,
    styleLabel: '爆速ターボ・ラバー',
    loadout: CPU_RIVAL_PRESETS[2],
  },
  {
    id: 'rival_kuro',
    handle: 'KURO_FANG',
    rank: 'RANK A',
    rating: 1410,
    styleLabel: '重装甲・鉄壁',
    loadout: CPU_RIVAL_PRESETS[3],
  },
  {
    id: 'rival_leo',
    handle: 'LEO_TITAN',
    rank: 'RANK A+',
    rating: 1490,
    styleLabel: '超持久・細メタル',
    loadout: CPU_RIVAL_PRESETS[4],
  },
  {
    id: 'rival_yuki',
    handle: 'YUKI_CHRONO',
    rank: 'RANK S',
    rating: 1620,
    styleLabel: '時空ギア・黄金軸',
    loadout: CPU_RIVAL_PRESETS[5],
  },
  {
    id: 'rival_ash',
    handle: 'ASH_BAHAMUT',
    rank: 'RANK S',
    rating: 1680,
    styleLabel: '竜神超強打・極太',
    loadout: CPU_RIVAL_PRESETS[6],
  },
];

export function pickRandomRivalProfile(excludeId?: string): CpuRivalProfile {
  const candidates = excludeId
    ? CPU_RIVAL_PROFILES.filter((r) => r.id !== excludeId)
    : CPU_RIVAL_PROFILES;
  const list = candidates.length > 0 ? candidates : CPU_RIVAL_PROFILES;
  return list[Math.floor(Math.random() * list.length)];
}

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

export function getInitialPreloadModelPaths(): string[] {
  const starterIds = new Set<string>([
    'top_drake',
    'top_titan',
    'mid_low_spring',
    'mid_std_ring',
    'bottom_flat_mode',
    'bottom_sharp_bearing',
  ]);
  return ALL_CATALOG_PARTS.filter((p) => starterIds.has(p.id)).map(
    (p) => p.modelPath,
  );
}
