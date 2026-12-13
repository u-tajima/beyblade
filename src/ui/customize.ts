import {
  BOTTOM_PARTS,
  MID_PARTS,
  TOP_PARTS,
  resolveLoadout,
  type LoadoutSelection,
} from '../data/partsCatalog';
import { GIMMICK_META } from '../physics/gimmickSystem';
import type { HighlightLayer } from '../render/beyRenderer';

export interface CustomizeCallbacks {
  onSelectionChange: (
    selection: LoadoutSelection,
    activeLayer: HighlightLayer,
  ) => void;
  onConfirmAssemble: (selection: LoadoutSelection) => void;
}

const PART_SHORT_TAG: Record<string, { title: string; sub: string }> = {
  top_drake: { title: 'TRI-EDGE', sub: '3枚アッパー' },
  top_titan: { title: 'PENTA', sub: '5枚スマッシュ' },
  top_aegis: { title: 'AEGIS', sub: '高慣性リング' },
  mid_low_spring: { title: 'LOW FRAME', sub: 'リコイル反撃' },
  mid_std_ring: { title: 'AERO RING', sub: '衝撃軽減' },
  mid_high_wing: { title: 'HIGH WING', sub: 'ウイング展開' },
  bottom_flat_mode: { title: 'RUSH FLAT', sub: 'モード切替' },
  bottom_sharp_bearing: { title: 'NEEDLE', sub: '持久ガード' },
  bottom_wide_anchor: { title: 'ANCHOR', sub: '場外耐性' },
};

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

  const atk = Math.round(
    Math.min(100, Math.max(30, 38 + jagged * 240 + bottom.friction * 48)),
  );
  const def = Math.round(
    Math.min(100, Math.max(30, 32 + top.mass * 22 + bottom.recovery * 32)),
  );
  const sta = Math.round(
    Math.min(100, Math.max(30, 26 + top.inertia * 38 + (1.35 - bottom.staminaDrain) * 75)),
  );
  const bst = Math.round(
    Math.min(100, Math.max(35, ((mid.burstResistance - 70) / 45) * 100)),
  );

  return { atk, def, sta, bst };
}

export class CustomizeOverlay {
  private readonly root: HTMLDivElement;
  private readonly assembleBanner: HTMLDivElement;
  private readonly statBars: Record<'atk' | 'def' | 'sta' | 'bst', HTMLDivElement>;
  private readonly gimmickLine: HTMLDivElement;
  private readonly tabButtons: Map<HighlightLayer, HTMLButtonElement> = new Map();
  private readonly cardsHost: HTMLDivElement;

  private activeLayer: HighlightLayer = 'top';
  private selection: LoadoutSelection;
  private readonly callbacks: CustomizeCallbacks;

  constructor(
    container: HTMLElement,
    initialSelection: LoadoutSelection,
    callbacks: CustomizeCallbacks,
  ) {
    this.selection = { ...initialSelection };
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.className = 'customize-root';

    this.root.innerHTML = `
      <div class="cyber-corners" aria-hidden="true"></div>

      <section class="custom-top">
        <div class="custom-header">
          <span class="custom-badge">CUSTOMIZE</span>
          <span class="custom-gimmicks" data-role="gimmick-line"></span>
        </div>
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

      <section class="custom-bottom">
        <div class="layer-tabs" data-role="layer-tabs">
          <button type="button" class="layer-tab active" data-layer="top">TOP</button>
          <button type="button" class="layer-tab" data-layer="mid">MID</button>
          <button type="button" class="layer-tab" data-layer="bottom">BOT</button>
        </div>
        <div class="part-cards" data-role="part-cards"></div>
        <div class="custom-actions">
          <button type="button" class="confirm-btn" data-role="confirm-btn">
            <span>決定</span>
          </button>
        </div>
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

    this.renderStats();
    this.renderTabsAndCards();
  }

  public getSelection(): LoadoutSelection {
    return { ...this.selection };
  }

  public getActiveLayer(): HighlightLayer {
    return this.activeLayer;
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  public setAssembleBannerVisible(visible: boolean): void {
    this.assembleBanner.classList.toggle('hidden', !visible);
  }

  private renderTabsAndCards(): void {
    for (const [layer, btn] of this.tabButtons.entries()) {
      btn.classList.toggle('active', layer === this.activeLayer);
    }

    const list =
      this.activeLayer === 'top'
        ? TOP_PARTS
        : this.activeLayer === 'mid'
          ? MID_PARTS
          : BOTTOM_PARTS;
    const selectedId =
      this.activeLayer === 'top'
        ? this.selection.topId
        : this.activeLayer === 'mid'
          ? this.selection.midId
          : this.selection.bottomId;

    this.cardsHost.innerHTML = '';
    for (const part of list) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `part-card${part.id === selectedId ? ' selected' : ''}`;
      card.dataset.partId = part.id;
      const meta = PART_SHORT_TAG[part.id] ?? { title: part.name, sub: '' };
      card.innerHTML = `
        <span class="part-card-title">${meta.title}</span>
        <span class="part-card-sub">${meta.sub}</span>
      `;
      card.addEventListener('click', () => {
        if (this.activeLayer === 'top') {
          this.selection = { ...this.selection, topId: part.id };
        } else if (this.activeLayer === 'mid') {
          this.selection = { ...this.selection, midId: part.id };
        } else {
          this.selection = { ...this.selection, bottomId: part.id };
        }
        this.renderStats();
        this.renderTabsAndCards();
        this.callbacks.onSelectionChange(this.getSelection(), this.activeLayer);
      });
      this.cardsHost.appendChild(card);
    }
  }

  private renderStats(): void {
    const stats = computeStatsPercent(this.selection);
    this.statBars.atk.style.transform = `scaleX(${(stats.atk / 100).toFixed(2)})`;
    this.statBars.def.style.transform = `scaleX(${(stats.def / 100).toFixed(2)})`;
    this.statBars.sta.style.transform = `scaleX(${(stats.sta / 100).toFixed(2)})`;
    this.statBars.bst.style.transform = `scaleX(${(stats.bst / 100).toFixed(2)})`;

    const loadout = resolveLoadout(this.selection);
    const midName = GIMMICK_META[loadout.mid.gimmickId].shortLabel;
    const botName = GIMMICK_META[loadout.bottom.gimmickId].shortLabel;
    this.gimmickLine.textContent = `${midName} / ${botName}`;
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Customize element not found: ${selector}`);
    }
    return el;
  }
}
