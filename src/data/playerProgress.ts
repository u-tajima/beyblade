import {
  ALL_CATALOG_PARTS,
  type CatalogPartMeta,
} from './partsCatalog';
import type { BeyId, FinishType, PartRarity } from '../physics/types';

const STORAGE_KEY = 'beyblade_gacha_save_v1';

export const SINGLE_PULL_COST = 100;
export const TEN_PULL_COST = 900;

export const STARTER_OWNED_IDS: readonly string[] = [
  'top_drake',
  'top_titan',
  'mid_low_spring',
  'mid_std_ring',
  'bottom_flat_mode',
  'bottom_sharp_bearing',
];

const DUPE_REFUND_BY_RARITY: Record<PartRarity, number> = {
  N: 30,
  R: 60,
  SR: 150,
  SSR: 400,
};

interface SavedProgress {
  coins: number;
  ownedIds: string[];
  totalPulls: number;
  wins: number;
}

export interface GachaPullItem {
  readonly part: CatalogPartMeta;
  readonly isNew: boolean;
  readonly refundCoins: number;
}

export interface ProgressSnapshot {
  readonly coins: number;
  readonly ownedCount: number;
  readonly totalParts: number;
  readonly totalPulls: number;
  readonly wins: number;
}

function rollRarity(guaranteedSrOrHigher: boolean): PartRarity {
  const r = Math.random();
  if (guaranteedSrOrHigher) {
    // 10連の10枠目：SR以上確定（SSR 18% / SR 82%）
    return r < 0.18 ? 'SSR' : 'SR';
  }
  // 通常排出率：SSR 6% / SR 20% / R 38% / N 36%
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
  private coins = 1500;
  private ownedSet: Set<string>;
  private totalPulls = 0;
  private wins = 0;

  constructor() {
    this.ownedSet = new Set<string>(STARTER_OWNED_IDS);
    this.load();
  }

  public getSnapshot(): ProgressSnapshot {
    return {
      coins: this.coins,
      ownedCount: this.ownedSet.size,
      totalParts: ALL_CATALOG_PARTS.length,
      totalPulls: this.totalPulls,
      wins: this.wins,
    };
  }

  public isOwned(partId: string): boolean {
    return this.ownedSet.has(partId);
  }

  public canAfford(cost: number): boolean {
    return this.coins >= cost;
  }

  /**
   * バトル決着時のコイン報酬を付与し、獲得コイン量を返す
   */
  public awardBattleReward(
    winner: BeyId | 'draw' | null,
    finishType: FinishType,
  ): number {
    let reward = 70;
    if (winner === 'player') {
      this.wins += 1;
      const finishBonus =
        finishType === 'burst' || finishType === 'over' ? 60 : 20;
      reward = 180 + finishBonus;
    } else if (winner === 'draw') {
      reward = 90;
    }
    this.coins += reward;
    this.save();
    return reward;
  }

  /**
   * 1回（100 COIN）または10連（900 COIN・SR以上1枠確定）ガチャを実行
   */
  public pullGacha(count: 1 | 10): GachaPullItem[] | null {
    const cost = count === 10 ? TEN_PULL_COST : SINGLE_PULL_COST;
    if (this.coins < cost) return null;

    this.coins -= cost;
    this.totalPulls += count;

    const results: GachaPullItem[] = [];
    for (let i = 0; i < count; i += 1) {
      const guaranteed = count === 10 && i === count - 1;
      const rarity = rollRarity(guaranteed);
      const part = pickPartByRarity(rarity);
      const isNew = !this.ownedSet.has(part.id);
      let refundCoins = 0;
      if (isNew) {
        this.ownedSet.add(part.id);
      } else {
        refundCoins = DUPE_REFUND_BY_RARITY[part.rarity];
        this.coins += refundCoins;
      }
      results.push({ part, isNew, refundCoins });
    }

    this.save();
    return results;
  }

  private load(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedProgress>;
      if (typeof parsed.coins === 'number' && Number.isFinite(parsed.coins)) {
        this.coins = Math.max(0, Math.floor(parsed.coins));
      }
      if (Array.isArray(parsed.ownedIds)) {
        const validIds = new Set(ALL_CATALOG_PARTS.map((p) => p.id));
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
    } catch (err) {
      console.warn('Failed to load gacha save:', err);
    }
  }

  private save(): void {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const payload: SavedProgress = {
        coins: this.coins,
        ownedIds: Array.from(this.ownedSet),
        totalPulls: this.totalPulls,
        wins: this.wins,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (err) {
      console.warn('Failed to save gacha progress:', err);
    }
  }
}
