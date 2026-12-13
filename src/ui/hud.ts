import {
  BOTTOM_PARTS,
  MID_PARTS,
  TOP_PARTS,
  getDefaultSelection,
  type LoadoutSelection,
} from '../data/partsCatalog';
import type { MacroWorldState, MicroContactKind } from '../physics/types';

export interface HudCallbacks {
  onPreviewChange: (tiltDeg: number, selection: LoadoutSelection) => void;
  onShoot: (tiltDeg: number, selection: LoadoutSelection) => void;
  onReset: () => void;
}

const PRESET_TILTS = [
  { deg: 0, label: '0°' },
  { deg: 16, label: '16°' },
  { deg: 30, label: '30°' },
] as const;

const IMPACT_LABELS: Record<MicroContactKind, string> = {
  clash: 'CLASH',
  upper: 'UPPER',
  smash: 'SMASH',
};

const SHORT_NAMES: Record<string, string> = {
  top_drake: 'TRI-EDGE',
  top_titan: 'PENTA',
  top_aegis: 'AEGIS',
  mid_low_spring: 'LOW',
  mid_std_ring: 'STD',
  mid_high_wing: 'HIGH',
  bottom_flat_mode: 'FLAT',
  bottom_sharp_bearing: 'NEEDLE',
  bottom_wide_anchor: 'ANCHOR',
};

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly slowVignette: HTMLDivElement;
  private readonly impactBadge: HTMLDivElement;
  private readonly playerFill: HTMLDivElement;
  private readonly cpuFill: HTMLDivElement;
  private readonly playerBurstFill: HTMLDivElement;
  private readonly cpuBurstFill: HTMLDivElement;
  private readonly readyPanel: HTMLDivElement;
  private readonly tiltSlider: HTMLInputElement;
  private readonly tiltReadout: HTMLSpanElement;
  private readonly tiltIcon: SVGSVGElement;
  private readonly presetButtons: HTMLButtonElement[] = [];
  private readonly topCycleValue: HTMLSpanElement;
  private readonly midCycleValue: HTMLSpanElement;
  private readonly botCycleValue: HTMLSpanElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly resultOverlay: HTMLDivElement;
  private readonly resultTitle: HTMLDivElement;
  private readonly resultSub: HTMLDivElement;

  private currentTiltDeg = 16;
  private selection: LoadoutSelection = getDefaultSelection('player');
  private lastPhase: MacroWorldState['phase'] | null = null;

  constructor(container: HTMLElement, callbacks: HudCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    this.root.innerHTML = `
      <div class="slow-vignette" data-role="slow-vignette"></div>

      <header class="hud-top">
        <div class="gauge-group gauge-player">
          <div class="gauge-head">
            <span class="gauge-dot dot-player"></span>
            <span class="gauge-label">YOU</span>
          </div>
          <div class="gauge-track">
            <div class="gauge-fill fill-player" data-role="player-fill"></div>
          </div>
          <div class="burst-track">
            <div class="burst-fill burst-player" data-role="player-burst"></div>
          </div>
        </div>
        <div class="gauge-vs">VS</div>
        <div class="gauge-group gauge-cpu">
          <div class="gauge-head gauge-head-right">
            <span class="gauge-label">CPU</span>
            <span class="gauge-dot dot-cpu"></span>
          </div>
          <div class="gauge-track">
            <div class="gauge-fill fill-cpu" data-role="cpu-fill"></div>
          </div>
          <div class="burst-track">
            <div class="burst-fill burst-cpu" data-role="cpu-burst"></div>
          </div>
        </div>
      </header>

      <div class="impact-banner" data-role="impact-badge"></div>

      <div class="result-overlay hidden" data-role="result-overlay">
        <div class="result-card">
          <div class="result-title" data-role="result-title">WIN</div>
          <div class="result-sub" data-role="result-sub">SPIN FINISH</div>
          <button type="button" class="primary-btn" data-role="rematch-btn">REMATCH</button>
        </div>
      </div>

      <footer class="hud-bottom">
        <div class="ready-panel" data-role="ready-panel">
          <div class="parts-row">
            <button type="button" class="part-chip" data-role="cycle-top">
              <span class="part-slot">TOP</span>
              <span class="part-val" data-role="val-top">TRI-EDGE</span>
            </button>
            <button type="button" class="part-chip" data-role="cycle-mid">
              <span class="part-slot">MID</span>
              <span class="part-val" data-role="val-mid">LOW</span>
            </button>
            <button type="button" class="part-chip" data-role="cycle-bot">
              <span class="part-slot">BOT</span>
              <span class="part-val" data-role="val-bot">FLAT</span>
            </button>
          </div>
          <div class="tilt-row">
            <div class="tilt-visual">
              <svg class="tilt-svg" data-role="tilt-icon" viewBox="0 0 36 36" width="30" height="30" aria-hidden="true">
                <line x1="6" y1="30" x2="30" y2="30" stroke="rgba(148,163,184,0.45)" stroke-width="2" stroke-linecap="round" />
                <g data-role="tilt-group">
                  <ellipse cx="18" cy="14" rx="11" ry="3.5" fill="#38bdf8" />
                  <polygon points="14,17 22,17 18,28" fill="#f59e0b" />
                </g>
              </svg>
              <span class="tilt-readout" data-role="tilt-readout">16°</span>
            </div>
            <div class="preset-group" data-role="preset-group"></div>
          </div>
          <input
            type="range"
            class="tilt-slider"
            data-role="tilt-slider"
            min="0"
            max="35"
            step="1"
            value="16"
            aria-label="Shoot tilt angle"
          />
          <button type="button" class="primary-btn shoot-btn" data-role="shoot-btn">
            SHOOT
          </button>
        </div>

        <button type="button" class="reset-fab hidden" data-role="reset-btn" aria-label="Reset">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>
      </footer>
    `;

    container.appendChild(this.root);

    this.slowVignette = this.mustQuery<HTMLDivElement>('[data-role="slow-vignette"]');
    this.impactBadge = this.mustQuery<HTMLDivElement>('[data-role="impact-badge"]');
    this.playerFill = this.mustQuery<HTMLDivElement>('[data-role="player-fill"]');
    this.cpuFill = this.mustQuery<HTMLDivElement>('[data-role="cpu-fill"]');
    this.playerBurstFill = this.mustQuery<HTMLDivElement>('[data-role="player-burst"]');
    this.cpuBurstFill = this.mustQuery<HTMLDivElement>('[data-role="cpu-burst"]');
    this.readyPanel = this.mustQuery<HTMLDivElement>('[data-role="ready-panel"]');
    this.tiltSlider = this.mustQuery<HTMLInputElement>('[data-role="tilt-slider"]');
    this.tiltReadout = this.mustQuery<HTMLSpanElement>('[data-role="tilt-readout"]');
    this.tiltIcon = this.mustQuery<SVGSVGElement>('[data-role="tilt-icon"]');
    this.topCycleValue = this.mustQuery<HTMLSpanElement>('[data-role="val-top"]');
    this.midCycleValue = this.mustQuery<HTMLSpanElement>('[data-role="val-mid"]');
    this.botCycleValue = this.mustQuery<HTMLSpanElement>('[data-role="val-bot"]');
    this.resetBtn = this.mustQuery<HTMLButtonElement>('[data-role="reset-btn"]');
    this.resultOverlay = this.mustQuery<HTMLDivElement>('[data-role="result-overlay"]');
    this.resultTitle = this.mustQuery<HTMLDivElement>('[data-role="result-title"]');
    this.resultSub = this.mustQuery<HTMLDivElement>('[data-role="result-sub"]');

    const presetGroup = this.mustQuery<HTMLDivElement>('[data-role="preset-group"]');
    for (const preset of PRESET_TILTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.textContent = preset.label;
      btn.dataset.deg = String(preset.deg);
      btn.addEventListener('click', () => {
        this.setTiltDeg(preset.deg);
        callbacks.onPreviewChange(this.currentTiltDeg, this.getSelection());
      });
      presetGroup.appendChild(btn);
      this.presetButtons.push(btn);
    }

    this.mustQuery<HTMLButtonElement>('[data-role="cycle-top"]').addEventListener(
      'click',
      () => {
        const idx = TOP_PARTS.findIndex((p) => p.id === this.selection.topId);
        const next = TOP_PARTS[(idx + 1) % TOP_PARTS.length];
        this.selection = { ...this.selection, topId: next.id };
        this.renderPartLabels();
        callbacks.onPreviewChange(this.currentTiltDeg, this.getSelection());
      },
    );

    this.mustQuery<HTMLButtonElement>('[data-role="cycle-mid"]').addEventListener(
      'click',
      () => {
        const idx = MID_PARTS.findIndex((p) => p.id === this.selection.midId);
        const next = MID_PARTS[(idx + 1) % MID_PARTS.length];
        this.selection = { ...this.selection, midId: next.id };
        this.renderPartLabels();
        callbacks.onPreviewChange(this.currentTiltDeg, this.getSelection());
      },
    );

    this.mustQuery<HTMLButtonElement>('[data-role="cycle-bot"]').addEventListener(
      'click',
      () => {
        const idx = BOTTOM_PARTS.findIndex(
          (p) => p.id === this.selection.bottomId,
        );
        const next = BOTTOM_PARTS[(idx + 1) % BOTTOM_PARTS.length];
        this.selection = { ...this.selection, bottomId: next.id };
        this.renderPartLabels();
        callbacks.onPreviewChange(this.currentTiltDeg, this.getSelection());
      },
    );

    this.tiltSlider.addEventListener('input', () => {
      this.setTiltDeg(Number(this.tiltSlider.value));
      callbacks.onPreviewChange(this.currentTiltDeg, this.getSelection());
    });

    this.mustQuery<HTMLButtonElement>('[data-role="shoot-btn"]').addEventListener(
      'click',
      () => {
        callbacks.onShoot(this.currentTiltDeg, this.getSelection());
      },
    );

    this.mustQuery<HTMLButtonElement>('[data-role="rematch-btn"]').addEventListener(
      'click',
      () => {
        callbacks.onReset();
      },
    );

    this.resetBtn.addEventListener('click', () => {
      callbacks.onReset();
    });

    this.setTiltDeg(this.currentTiltDeg);
    this.renderPartLabels();
  }

  public getTiltDeg(): number {
    return this.currentTiltDeg;
  }

  public getSelection(): LoadoutSelection {
    return { ...this.selection };
  }

  public sync(state: Readonly<MacroWorldState>): void {
    const [player, cpu] = state.beys;
    const pRatio =
      player.isOut || player.isBursted
        ? 0
        : Math.max(0, Math.min(1, player.omega / Math.max(1, player.maxOmega)));
    const cRatio =
      cpu.isOut || cpu.isBursted
        ? 0
        : Math.max(0, Math.min(1, cpu.omega / Math.max(1, cpu.maxOmega)));

    const pBurst = Math.max(
      0,
      Math.min(1, player.burstDamage / Math.max(1, player.burstResistance)),
    );
    const cBurst = Math.max(
      0,
      Math.min(1, cpu.burstDamage / Math.max(1, cpu.burstResistance)),
    );

    this.playerFill.style.transform = `scaleX(${pRatio.toFixed(3)})`;
    this.cpuFill.style.transform = `scaleX(${cRatio.toFixed(3)})`;
    this.playerBurstFill.style.transform = `scaleX(${pBurst.toFixed(3)})`;
    this.cpuBurstFill.style.transform = `scaleX(${cBurst.toFixed(3)})`;

    this.slowVignette.style.opacity = state.micro.active
      ? (state.micro.zoomWeight * 0.85).toFixed(2)
      : '0';

    if (
      state.phase === 'running' &&
      state.micro.lastKind &&
      state.micro.sinceImpactSec < 0.72
    ) {
      const fade = Math.max(0, 1 - state.micro.sinceImpactSec / 0.72);
      this.impactBadge.textContent = IMPACT_LABELS[state.micro.lastKind];
      this.impactBadge.dataset.kind = state.micro.lastKind;
      this.impactBadge.style.opacity = fade.toFixed(2);
    } else {
      this.impactBadge.style.opacity = '0';
    }

    if (state.phase === this.lastPhase) return;
    this.lastPhase = state.phase;

    if (state.phase === 'ready') {
      this.readyPanel.classList.remove('hidden');
      this.resetBtn.classList.add('hidden');
      this.resultOverlay.classList.add('hidden');
    } else if (state.phase === 'running') {
      this.readyPanel.classList.add('hidden');
      this.resetBtn.classList.remove('hidden');
      this.resultOverlay.classList.add('hidden');
    } else {
      this.readyPanel.classList.add('hidden');
      this.resetBtn.classList.add('hidden');
      this.resultOverlay.classList.remove('hidden');

      const { winner, finishType } = state.result;
      if (winner === 'player') {
        this.resultTitle.textContent = 'WIN';
        this.resultTitle.dataset.outcome = 'win';
      } else if (winner === 'cpu') {
        this.resultTitle.textContent = 'LOSE';
        this.resultTitle.dataset.outcome = 'lose';
      } else {
        this.resultTitle.textContent = 'DRAW';
        this.resultTitle.dataset.outcome = 'draw';
      }

      if (finishType === 'over') {
        this.resultSub.textContent = 'OVER FINISH';
      } else if (finishType === 'spin') {
        this.resultSub.textContent = 'SPIN FINISH';
      } else if (finishType === 'burst') {
        this.resultSub.textContent = 'BURST FINISH';
      } else {
        this.resultSub.textContent = 'DOUBLE OUT';
      }
    }
  }

  private setTiltDeg(deg: number): void {
    this.currentTiltDeg = Math.max(0, Math.min(35, Math.round(deg)));
    this.tiltSlider.value = String(this.currentTiltDeg);
    this.tiltReadout.textContent = `${this.currentTiltDeg}°`;

    const group =
      this.tiltIcon.querySelector<SVGGElement>('[data-role="tilt-group"]');
    if (group) {
      group.setAttribute('transform', `rotate(${this.currentTiltDeg} 18 28)`);
    }

    for (const btn of this.presetButtons) {
      const btnDeg = Number(btn.dataset.deg);
      btn.classList.toggle('active', Math.abs(btnDeg - this.currentTiltDeg) <= 1);
    }
  }

  private renderPartLabels(): void {
    this.topCycleValue.textContent =
      SHORT_NAMES[this.selection.topId] ?? this.selection.topId;
    this.midCycleValue.textContent =
      SHORT_NAMES[this.selection.midId] ?? this.selection.midId;
    this.botCycleValue.textContent =
      SHORT_NAMES[this.selection.bottomId] ?? this.selection.bottomId;
  }

  private mustQuery<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) {
      throw new Error(`HUD element not found: ${selector}`);
    }
    return el;
  }
}
