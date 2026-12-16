import {
  ALL_CATALOG_PARTS,
  getDefaultSelection,
  type CatalogPartMeta,
  type LoadoutSelection,
} from './partsCatalog';
import type { BeyId, FinishType, PartRarity } from '../physics/types';

const STORAGE_KEY = 'beyblade_gacha_save_v2';

export const SINGLE_PULL_COST = 10;

export const STARTER_OWNED_IDS: readonly string[] = [
  'top_drake',
  'top_titan',
  'mid_low_spring',
  'mid_std_ring',
  'bottom_flat_mode',
  'bottom_sharp_bearing',
];

const DUPE_REFUND_BY_RARITY: Record<PartRarity, number> = {
  N: 3,
  R: 5,
  SR: 8,
  SSR: 15,
};

interface SavedProgress {
  diamonds: number;
  ownedIds: string[];
  totalPulls: number;
  wins: number;
  rating: number;
  assembledLoadout: LoadoutSelection;
}

export interface GachaPullItem {
  readonly part: CatalogPartMeta;
  readonly isNew: boolean;
  readonly refundDiamonds: number;
}

export interface ProgressSnapshot {
  readonly diamonds: number;
  readonly ownedCount: number;
  readonly totalParts: number;
  readonly totalPulls: number;
  readonly wins: number;
  readonly rating: number;
  readonly rankLabel: string;
}

export function getRankLabel(rating: number): string {
  if (rating >= 1600) return 'RANK S';
  if (rating >= 1420) return 'RANK A';
  if (rating >= 1260) return 'RANK B+';
  if (rating >= 1140) return 'RANK B';
  return 'RANK C';
}

function rollRarity(): PartRarity {
  const r = Math.random();
  // SSR 6% / SR 20% / R 38% / N 36%
  if (r < 0.06) return 'SSR';
  if (r < 0.26) return 'SR';
  if (r < 0.64) return 'R';
  return 'N';
}

function pickPartByRarity(rarity: PartRarity): CatalogPartMeta {
  const pool = ALL_CATALOG_PARTS.filter((p) => p.rarity === rarity);
  if (pool.length === 0) {
    return ALL_CATALOG_PARTS[0];
  }
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx];
}

export class PlayerProgressStore {
  private diamonds = 150;
  private ownedSet: Set<string>;
  private totalPulls = 0;
  private wins = 0;
  private rating = 1200;
  private assembledLoadout: LoadoutSelection = getDefaultSelection('player');

  constructor() {
    this.ownedSet = new Set<string>(STARTER_OWNED_IDS);
    this.load();
  }

  public getSnapshot(): ProgressSnapshot {
    return {
      diamonds: this.diamonds,
      ownedCount: this.ownedSet.size,
      totalParts: ALL_CATALOG_PARTS.length,
      totalPulls: this.totalPulls,
      wins: this.wins,
      rating: this.rating,
      rankLabel: getRankLabel(this.rating),
    };
  }

  public getAssembledLoadout(): LoadoutSelection {
    return { ...this.assembledLoadout };
  }

  public setAssembledLoadout(selection: LoadoutSelection): void {
    if (
      !this.ownedSet.has(selection.topId) ||
      !this.ownedSet.has(selection.midId) ||
      !this.ownedSet.has(selection.bottomId)
    ) {
      return;
    }
    this.assembledLoadout = { ...selection };
    this.save();
  }

  public isOwned(partId: string): boolean {
    return this.ownedSet.has(partId);
  }

  public canAfford(cost: number): boolean {
    return this.diamonds >= cost;
  }

  /**
   * バトル決着時のダイヤ報酬とレート変動を反映し、獲得ダイヤ数を返す
   */
  public awardBattleReward(
    winner: BeyId | 'draw' | null,
    finishType: FinishType,
  ): number {
    let reward = 4;
    if (winner === 'player') {
      this.wins += 1;
      const finishBonus =
        finishType === 'burst' || finishType === 'over' ? 5 : 2;
      reward = 10 + finishBonus;
      this.rating = Math.min(2400, this.rating + 24);
    } else if (winner === 'draw') {
      reward = 5;
      this.rating = Math.min(2400, this.rating + 4);
    } else {
      this.rating = Math.max(900, this.rating - 10);
    }
    this.diamonds += reward;
    this.save();
    return reward;
  }

  /**
   * 単発ガチャ（10ダイヤ）を実行
   */
  public pullSingleGacha(): GachaPullItem | null {
    if (this.diamonds < SINGLE_PULL_COST) return null;

    this.diamonds -= SINGLE_PULL_COST;
    this.totalPulls += 1;

    const rarity = rollRarity();
    const part = pickPartByRarity(rarity);
    const isNew = !this.ownedSet.has(part.id);
    let refundDiamonds = 0;
    if (isNew) {
      this.ownedSet.add(part.id);
    } else {
      refundDiamonds = DUPE_REFUND_BY_RARITY[part.rarity];
      this.diamonds += refundDiamonds;
    }

    this.save();
    return { part, isNew, refundDiamonds };
  }

  private load(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedProgress>;
      if (typeof parsed.diamonds === 'number' && Number.isFinite(parsed.diamonds)) {
        this.diamonds = Math.max(0, Math.floor(parsed.diamonds));
      }
      const validIds = new Set(ALL_CATALOG_PARTS.map((p) => p.id));
      if (Array.isArray(parsed.ownedIds)) {
        for (const id of parsed.ownedIds) {
          if (typeof id === 'string' && validIds.has(id)) {
            this.ownedSet.add(id);
          }
        }
      }
      if (typeof parsed.totalPulls === 'number') {
        this.totalPulls = Math.max(0, Math.floor(parsed.totalPulls));
      }
      if (typeof parsed.wins === 'number') {
        this.wins = Math.max(0, Math.floor(parsed.wins));
      }
      if (typeof parsed.rating === 'number' && Number.isFinite(parsed.rating)) {
        this.rating = Math.max(900, Math.min(2400, Math.floor(parsed.rating)));
      }
      if (parsed.assembledLoadout) {
        const s = parsed.assembledLoadout;
        if (
          this.ownedSet.has(s.topId) &&
          this.ownedSet.has(s.midId) &&
          this.ownedSet.has(s.bottomId)
        ) {
          this.assembledLoadout = {
            topId: s.topId,
            midId: s.midId,
            bottomId: s.bottomId,
          };
        }
      }
    } catch (err) {
      console.warn('Failed to load gacha save:', err);
    }
  }

  private save(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const payload: SavedProgress = {
        diamonds: this.diamonds,
        ownedIds: Array.from(this.ownedSet),
        totalPulls: this.totalPulls,
        wins: this.wins,
        rating: this.rating,
        assembledLoadout: this.assembledLoadout,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn('Failed to save gacha progress:', err);
    }
  }
}
