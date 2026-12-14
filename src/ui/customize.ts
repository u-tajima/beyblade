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

const PART_SHORT_TAG: Record<
  string,
  { title: string; sub: string; accent: string }
> = {
  top_drake: { title: 'DRAKE', sub: '3枚アッパー', accent: '#38bdf8' },
  top_titan: { title: 'TITAN', sub: '5枚スマッシュ', accent: '#f43f5e' },
  top_aegis: { title: 'AEGIS', sub: '12枚円環防御', accent: '#10b981' },
  top_valkyrie: { title: 'VALKYRIE', sub: '4枚二段連撃', accent: '#e11d48' },
  top_phoenix: { title: 'PHOENIX', sub: '6枚高慣性翼', accent: '#f97316' },
  top_cerberus: { title: 'CERBERUS', sub: '2枚超重打撃', accent: '#22c55e' },
  mid_ultra_low: { title: '超低 55', sub: 'ターボ加速', accent: '#f43f5e' },
  mid_low_spring: { title: '低 60', sub: '反撃カウンター', accent: '#38bdf8' },
  mid_std_ring: { title: '中 70・持久', sub: '鉄壁ガード', accent: '#10b981' },
  mid_heavy_guard: { title: '重 75・重量', sub: '鉄壁ガード', accent: '#a855f7' },
  mid_high_wing: { title: '超高 85', sub: '巨大刃展開', accent: '#f97316' },
  bottom_flat_mode: { title: 'WIDE FLAT', sub: '太軸・動き回る', accent: '#38bdf8' },
  bottom_rush_gear: { title: 'RUBBER FLAT', sub: '太ラバー・高密着', accent: '#e11d48' },
  bottom_wide_anchor: { title: 'RUBBER DEF', sub: 'ラバー・滑りにくい', accent: '#f97316' },
  bottom_sharp_bearing: { title: 'METAL NEEDLE', sub: '細メタル・安定', accent: '#10b981' },
  bottom_ball_eternal: { title: 'POM BALL', sub: '細球・究極持久', accent: '#f59e0b' },
};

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
    Math.min(100, Math.max(28, 34 + jagged * 220 + bottom.friction * 46)),
  );
  const def = Math.round(
    Math.min(
      100,
      Math.max(28, 22 + totalMass * 22 + bottom.grip * 28 + bottom.recovery * 18),
    ),
  );
  const sta = Math.round(
    Math.min(
      100,
      Math.max(28, 22 + totalInertia * 36 + (1.36 - bottom.staminaDrain) * 70),
    ),
  );
  const bst = Math.round(
    Math.min(100, Math.max(30, ((mid.burstResistance - 75) / 50) * 100)),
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
      const meta = PART_SHORT_TAG[part.id] ?? {
        title: part.name,
        sub: '',
        accent: '#38bdf8',
      };
      card.style.setProperty('--part-accent', meta.accent);
      card.innerHTML = `
        <span class="part-card-bar" aria-hidden="true"></span>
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
    const midSkill = GIMMICK_META[loadout.mid.gimmickId].nameJa;
    const widthJa = TIP_WIDTH_JA[loadout.bottom.tipWidth];
    const matJa = TIP_MATERIAL_JA[loadout.bottom.tipMaterial];
    this.gimmickLine.textContent = `高さ${loadout.mid.heightLabel}・${midSkill}・${widthJa}${matJa}`;
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`Customize element not found: ${selector}`);
    }
    return el;
  }
}
