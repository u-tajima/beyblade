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
  onDraftChange: (
    selection: LoadoutSelection,
    activeLayer: HighlightLayer,
  ) => void;
  onAssembleConfirm: (selection: LoadoutSelection) => void;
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

function selectionsEqual(a: LoadoutSelection, b: LoadoutSelection): boolean {
  return a.topId === b.topId && a.midId === b.midId && a.bottomId === b.bottomId;
}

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
  private readonly diamondEl: HTMLSpanElement;
  private readonly collectionEl: HTMLSpanElement;
  private readonly toastEl: HTMLDivElement;
  private readonly assembleBtn: HTMLButtonElement;
  private readonly assembleBtnLabel: HTMLSpanElement;
  private readonly tabButtons: Map<HighlightLayer, HTMLButtonElement> = new Map();
  private readonly cardsHost: HTMLDivElement;

  private activeLayer: HighlightLayer = 'top';
  private draftSelection: LoadoutSelection;
  private assembledSelection: LoadoutSelection;
  private readonly store: PlayerProgressStore;
  private readonly callbacks: CustomizeCallbacks;
  private toastTimerId: number | null = null;

  constructor(
    container: HTMLElement,
    initialSelection: LoadoutSelection,
    store: PlayerProgressStore,
    callbacks: CustomizeCallbacks,
  ) {
    this.draftSelection = { ...initialSelection };
    this.assembledSelection = { ...initialSelection };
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
            <div class="diamond-pill diamond-pill-sm">
              <svg viewBox="0 0 20 20" width="12" height="12" fill="none" aria-hidden="true">
                <polygon points="10,2 17.5,8.2 10,18 2.5,8.2" fill="#38bdf8" stroke="#e0f2fe" stroke-width="1.3" />
                <polygon points="10,2 13.4,8.2 10,18 6.6,8.2" fill="rgba(224,242,254,0.45)" />
              </svg>
              <span data-role="custom-diamonds">150</span>
            </div>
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

      <div class="lock-toast hidden" data-role="custom-toast">ガチャで解放できます</div>

      <section class="custom-bottom">
        <div class="layer-tabs" data-role="layer-tabs">
          <button type="button" class="layer-tab active" data-layer="top">TOP</button>
          <button type="button" class="layer-tab" data-layer="mid">MID</button>
          <button type="button" class="layer-tab" data-layer="bottom">BOT</button>
        </div>
        <div class="part-thumb-grid" data-role="part-cards"></div>
        <button type="button" class="assemble-confirm-btn" data-role="assemble-btn">
          <span data-role="assemble-btn-label">アセンブル確定</span>
        </button>
      </section>
    `;

    this.assembleBanner = document.createElement('div');
    this.assembleBanner.className = 'assemble-banner hidden';
    this.assembleBanner.innerHTML = `
      <div class="assemble-banner-inner">アセンブル完了</div>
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
    this.diamondEl = this.mustQuery<HTMLSpanElement>('[data-role="custom-diamonds"]');
    this.collectionEl = this.mustQuery<HTMLSpanElement>('[data-role="custom-collection"]');
    this.toastEl = this.mustQuery<HTMLDivElement>('[data-role="custom-toast"]');
    this.assembleBtn = this.mustQuery<HTMLButtonElement>('[data-role="assemble-btn"]');
    this.assembleBtnLabel = this.mustQuery<HTMLSpanElement>('[data-role="assemble-btn-label"]');
    this.cardsHost = this.mustQuery<HTMLDivElement>('[data-role="part-cards"]');

    for (const layer of ['top', 'mid', 'bottom'] as const) {
      const btn = this.mustQuery<HTMLButtonElement>(`[data-layer="${layer}"]`);
      this.tabButtons.set(layer, btn);
      btn.addEventListener('click', () => {
        this.activeLayer = layer;
        this.renderTabsAndCards();
        this.callbacks.onDraftChange(this.getDraftSelection(), this.activeLayer);
      });
    }

    this.assembleBtn.addEventListener('click', () => {
      this.assembledSelection = { ...this.draftSelection };
      this.syncAssembleButtonState();
      this.callbacks.onAssembleConfirm(this.getAssembledSelection());
    });

    this.refresh();
  }

  public getDraftSelection(): LoadoutSelection {
    return { ...this.draftSelection };
  }

  public getAssembledSelection(): LoadoutSelection {
    return { ...this.assembledSelection };
  }

  public syncDraftToAssembled(): void {
    this.draftSelection = { ...this.assembledSelection };
    this.refresh();
  }

  public getActiveLayer(): HighlightLayer {
    return this.activeLayer;
  }

  public setActiveLayer(layer: HighlightLayer): void {
    this.activeLayer = layer;
    this.renderTabsAndCards();
    this.callbacks.onDraftChange(this.getDraftSelection(), this.activeLayer);
  }

  public equipPart(layer: HighlightLayer, partId: string): void {
    if (!this.store.isOwned(partId)) return;
    this.activeLayer = layer;
    if (layer === 'top') {
      this.draftSelection = { ...this.draftSelection, topId: partId };
    } else if (layer === 'mid') {
      this.draftSelection = { ...this.draftSelection, midId: partId };
    } else {
      this.draftSelection = { ...this.draftSelection, bottomId: partId };
    }
    this.refresh();
    this.callbacks.onDraftChange(this.getDraftSelection(), this.activeLayer);
  }

  public refresh(): void {
    const snap = this.store.getSnapshot();
    this.diamondEl.textContent = snap.diamonds.toLocaleString();
    this.collectionEl.textContent = `${snap.ownedCount}/${snap.totalParts}`;
    this.renderStats();
    this.renderTabsAndCards();
    this.syncAssembleButtonState();
  }

  public showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
    }
    this.toastTimerId = window.setTimeout(() => {
      this.toastTimerId = null;
      this.toastEl.classList.add('hidden');
    }, 1800);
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

  private syncAssembleButtonState(): void {
    const isDirty = !selectionsEqual(this.draftSelection, this.assembledSelection);
    this.assembleBtn.classList.toggle('is-dirty', isDirty);
    this.assembleBtnLabel.textContent = isDirty ? 'アセンブル確定' : 'アセンブル';
  }

  private renderStats(): void {
    const pct = computeStatsPercent(this.draftSelection);
    this.statBars.atk.style.width = `${pct.atk}%`;
    this.statBars.def.style.width = `${pct.def}%`;
    this.statBars.sta.style.width = `${pct.sta}%`;
    this.statBars.bst.style.width = `${pct.bst}%`;

    const loadout = resolveLoadout(this.draftSelection);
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
            selected: p.id === this.draftSelection.topId,
            owned: this.store.isOwned(p.id),
          }))
        : this.activeLayer === 'mid'
          ? MID_PARTS.map((p) => ({
              id: p.id,
              rarity: p.rarity,
              selected: p.id === this.draftSelection.midId,
              owned: this.store.isOwned(p.id),
            }))
          : BOTTOM_PARTS.map((p) => ({
              id: p.id,
              rarity: p.rarity,
              selected: p.id === this.draftSelection.bottomId,
              owned: this.store.isOwned(p.id),
            }));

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
          this.showToast('ガチャで解放できます');
          return;
        }
        if (this.activeLayer === 'top') {
          this.draftSelection = { ...this.draftSelection, topId: item.id };
        } else if (this.activeLayer === 'mid') {
          this.draftSelection = { ...this.draftSelection, midId: item.id };
        } else {
          this.draftSelection = { ...this.draftSelection, bottomId: item.id };
        }
        this.renderStats();
        this.renderTabsAndCards();
        this.syncAssembleButtonState();
        this.callbacks.onDraftChange(this.getDraftSelection(), this.activeLayer);
      });

      this.cardsHost.appendChild(tile);
    }
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Customize element not found: ${selector}`);
    }
    return el;
  }
}
