import {
  BOTTOM_PARTS,
  MID_PARTS,
  PART_DISPLAY_META,
  TOP_PARTS,
  getPartThumbUrl,
  resolveLoadout,
  type LoadoutSelection,
} from '../data/partsCatalog';
import type { PlayerProgressStore } from '../data/playerProgress';
import { GIMMICK_META } from '../physics/gimmickSystem';
import type { HighlightLayer } from '../render/beyRenderer';

export interface CustomizeCallbacks {
  onSelectionChange: (
    selection: LoadoutSelection,
    activeLayer: HighlightLayer,
  ) => void;
  onConfirmAssemble: (selection: LoadoutSelection) => void;
}

const TIP_WIDTH_JA = {
  wide: '太軸',
  medium: '中軸',
  thin: '細軸',
} as const;

const TIP_MATERIAL_JA = {
  rubber: 'ラバー',
  pom: 'POM',
  metal: 'メタル',
} as const;

function computeStatsPercent(selection: LoadoutSelection): {
  atk: number;
  def: number;
  sta: number;
  bst: number;
} {
  const { top, mid, bottom } = resolveLoadout(selection);
  const maxR = Math.max(...top.profile.radius);
  const minR = Math.min(...top.profile.radius);
  const jagged = maxR - minR;
  const totalMass = top.mass + mid.massBonus;
  const totalInertia = top.inertia + mid.inertiaBonus;

  const atk = Math.round(
    Math.min(100, Math.max(28, 34 + jagged * 210 + bottom.friction * 44)),
  );
  const def = Math.round(
    Math.min(
      100,
      Math.max(28, 20 + totalMass * 21 + bottom.grip * 28 + bottom.recovery * 18),
    ),
  );
  const sta = Math.round(
    Math.min(
      100,
      Math.max(28, 20 + totalInertia * 34 + (1.36 - bottom.staminaDrain) * 68),
    ),
  );
  const bst = Math.round(
    Math.min(100, Math.max(30, ((mid.burstResistance - 78) / 60) * 100)),
  );

  return { atk, def, sta, bst };
}

export class CustomizeOverlay {
  private readonly root: HTMLDivElement;
  private readonly assembleBanner: HTMLDivElement;
  private readonly statBars: Record<'atk' | 'def' | 'sta' | 'bst', HTMLDivElement>;
  private readonly gimmickLine: HTMLDivElement;
  private readonly coinEl: HTMLSpanElement;
  private readonly collectionEl: HTMLSpanElement;
  private readonly lockToast: HTMLDivElement;
  private readonly tabButtons: Map<HighlightLayer, HTMLButtonElement> = new Map();
  private readonly cardsHost: HTMLDivElement;

  private activeLayer: HighlightLayer = 'top';
  private selection: LoadoutSelection;
  private readonly store: PlayerProgressStore;
  private readonly callbacks: CustomizeCallbacks;
  private toastTimerId: number | null = null;

  constructor(
    container: HTMLElement,
    initialSelection: LoadoutSelection,
    store: PlayerProgressStore,
    callbacks: CustomizeCallbacks,
  ) {
    this.selection = { ...initialSelection };
    this.store = store;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'customize-root hidden';

    this.root.innerHTML = `
      <section class="custom-top">
        <div class="custom-topbar">
          <div class="custom-header-left">
            <span class="custom-badge">CUSTOM</span>
            <span class="collection-chip" data-role="custom-collection">6/27</span>
          </div>
          <div class="custom-header-right">
            <div class="coin-pill coin-pill-sm">
              <svg viewBox="0 0 20 20" width="12" height="12" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="8" fill="#d4af37" stroke="#f5e6a3" stroke-width="1.4" />
                <polygon points="10,4.8 13.2,10 10,15.2 6.8,10" fill="#5c4310" />
              </svg>
              <span data-role="custom-coins">1,500</span>
            </div>
            <button type="button" class="custom-battle-mini" data-role="confirm-btn">
              <span>出撃</span>
            </button>
          </div>
        </div>
        <div class="custom-gimmicks" data-role="gimmick-line"></div>
        <div class="stat-grid">
          <div class="stat-row">
            <span class="stat-name">アタック</span>
            <div class="stat-track"><div class="stat-fill" data-stat="atk"></div></div>
          </div>
          <div class="stat-row">
            <span class="stat-name">ディフェンス</span>
            <div class="stat-track"><div class="stat-fill" data-stat="def"></div></div>
          </div>
          <div class="stat-row">
            <span class="stat-name">スタミナ</span>
            <div class="stat-track"><div class="stat-fill" data-stat="sta"></div></div>
          </div>
          <div class="stat-row">
            <span class="stat-name">バースト耐性</span>
            <div class="stat-track"><div class="stat-fill stat-fill-gold" data-stat="bst"></div></div>
          </div>
        </div>
      </section>

      <div class="lock-toast hidden" data-role="lock-toast">ガチャで解放できます</div>

      <section class="custom-bottom">
        <div class="layer-tabs" data-role="layer-tabs">
          <button type="button" class="layer-tab active" data-layer="top">TOP</button>
          <button type="button" class="layer-tab" data-layer="mid">MID</button>
          <button type="button" class="layer-tab" data-layer="bottom">BOT</button>
        </div>
        <div class="part-thumb-grid" data-role="part-cards"></div>
      </section>
    `;

    this.assembleBanner = document.createElement('div');
    this.assembleBanner.className = 'assemble-banner hidden';
    this.assembleBanner.innerHTML = `
      <div class="assemble-banner-inner">アセンブリ完了</div>
    `;

    container.appendChild(this.root);
    container.appendChild(this.assembleBanner);

    this.statBars = {
      atk: this.mustQuery<HTMLDivElement>('[data-stat="atk"]'),
      def: this.mustQuery<HTMLDivElement>('[data-stat="def"]'),
      sta: this.mustQuery<HTMLDivElement>('[data-stat="sta"]'),
      bst: this.mustQuery<HTMLDivElement>('[data-stat="bst"]'),
    };
    this.gimmickLine = this.mustQuery<HTMLDivElement>('[data-role="gimmick-line"]');
    this.coinEl = this.mustQuery<HTMLSpanElement>('[data-role="custom-coins"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="custom-collection"]');
    this.lockToast = this.mustQuery<HTMLDivElement>('[data-role="lock-toast"]');
    this.cardsHost = this.mustQuery<HTMLDivElement>('[data-role="part-cards"]');

    for (const layer of ['top', 'mid', 'bottom'] as const) {
      const btn = this.mustQuery<HTMLButtonElement>(`[data-layer="${layer}"]`);
      this.tabButtons.set(layer, btn);
      btn.addEventListener('click', () => {
        this.activeLayer = layer;
        this.renderTabsAndCards();
        this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
      });
    }

    this.mustQuery<HTMLButtonElement>('[data-role="confirm-btn"]').addEventListener(
      'click',
      () => {
        this.callbacks.onConfirmAssemble(this.getSelection());
      },
    );

    this.refresh();
  }

  public getSelection(): LoadoutSelection {
    return { ...this.selection };
  }

  public getActiveLayer(): HighlightLayer {
    return this.activeLayer;
  }

  public setActiveLayer(layer: HighlightLayer): void {
    this.activeLayer = layer;
    this.renderTabsAndCards();
    this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
  }

  public equipPart(layer: HighlightLayer, partId: string): void {
    if (!this.store.isOwned(partId)) return;
    this.activeLayer = layer;
    if (layer === 'top') {
      this.selection = { ...this.selection, topId: partId };
    } else if (layer === 'mid') {
      this.selection = { ...this.selection, midId: partId };
    } else {
      this.selection = { ...this.selection, bottomId: partId };
    }
    this.refresh();
    this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
  }

  public refresh(): void {
    const snap = this.store.getSnapshot();
    this.coinEl.textContent = snap.coins.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount}/${snap.totalParts}`;
    this.renderStats();
    this.renderTabsAndCards();
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
    if (visible) {
      this.refresh();
    }
  }

  public setAssembleBannerVisible(visible: boolean): void {
    this.assembleBanner.classList.toggle('hidden', !visible);
  }

  private renderStats(): void {
    const pct = computeStatsPercent(this.selection);
    this.statBars.atk.style.width = `${pct.atk}%`;
    this.statBars.def.style.width = `${pct.def}%`;
    this.statBars.sta.style.width = `${pct.sta}%`;
    this.statBars.bst.style.width = `${pct.bst}%`;

    const loadout = resolveLoadout(this.selection);
    const midSkill = GIMMICK_META[loadout.mid.gimmickId];
    const botDesc = `${TIP_WIDTH_JA[loadout.bottom.tipWidth]}${TIP_MATERIAL_JA[loadout.bottom.tipMaterial]}`;
    this.gimmickLine.textContent = `高さ${loadout.mid.heightLabel}・${midSkill.shortLabel}・${botDesc}`;
  }

  private renderTabsAndCards(): void {
    for (const [layer, btn] of this.tabButtons) {
      btn.classList.toggle('active', layer === this.activeLayer);
    }

    this.cardsHost.innerHTML = '';

    const rawItems =
      this.activeLayer === 'top'
        ? TOP_PARTS.map((p) => ({
            id: p.id,
            rarity: p.rarity,
            selected: p.id === this.selection.topId,
            owned: this.store.isOwned(p.id),
          }))
        : this.activeLayer === 'mid'
          ? MID_PARTS.map((p) => ({
              id: p.id,
              rarity: p.rarity,
              selected: p.id === this.selection.midId,
              owned: this.store.isOwned(p.id),
            }))
          : BOTTOM_PARTS.map((p) => ({
              id: p.id,
              rarity: p.rarity,
              selected: p.id === this.selection.bottomId,
              owned: this.store.isOwned(p.id),
            }));

    // 所持パーツを優先して前に並べる
    const items = [...rawItems].sort((a, b) => Number(b.owned) - Number(a.owned));

    for (const item of items) {
      const meta = PART_DISPLAY_META[item.id] ?? {
        title: item.id,
        sub: '',
        accent: '#94a3b8',
      };
      const tile = document.createElement('button');
      tile.type = 'button';
      const rarityLower = item.rarity.toLowerCase();
      tile.className = [
        'part-tile',
        `rarity-${rarityLower}`,
        item.selected ? 'selected' : '',
        item.owned ? '' : 'locked',
      ]
        .filter(Boolean)
        .join(' ');
      tile.dataset.partId = item.id;
      tile.setAttribute('aria-label', meta.title);

      const lockIcon = item.owned
        ? ''
        : `<span class="part-tile-lock" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="4" y="9" width="12" height="8" rx="2" />
              <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
            </svg>
          </span>`;

      tile.innerHTML = `
        <span class="rarity-pill rarity-${rarityLower}">${item.rarity}</span>
        ${lockIcon}
        <div class="part-tile-art">
          <img src="${getPartThumbUrl(item.id)}" alt="${meta.title}" loading="lazy" />
        </div>
        <span class="part-tile-label">${meta.title}</span>
      `;

      tile.addEventListener('click', () => {
        if (!item.owned) {
          this.showLockToast();
          return;
        }
        if (this.activeLayer === 'top') {
          this.selection = { ...this.selection, topId: item.id };
        } else if (this.activeLayer === 'mid') {
          this.selection = { ...this.selection, midId: item.id };
        } else {
          this.selection = { ...this.selection, bottomId: item.id };
        }
        this.renderStats();
        this.renderTabsAndCards();
        this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
      });

      this.cardsHost.appendChild(tile);
    }
  }

  private showLockToast(): void {
    this.lockToast.classList.remove('hidden');
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
    }
    this.toastTimerId = window.setTimeout(() => {
      this.toastTimerId = null;
      this.lockToast.classList.add('hidden');
    }, 1500);
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Customize element not found: ${selector}`);
    }
    return el;
  }
}
