export interface TitleScreenCallbacks {
  onStart: () => void;
}

export class TitleScreen {
  private readonly root: HTMLDivElement;

  constructor(container: HTMLElement, callbacks: TitleScreenCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'title-root';
    this.root.setAttribute('role', 'button');
    this.root.setAttribute('tabindex', '0');
    this.root.setAttribute('aria-label', 'タップしてスタート');

    this.root.innerHTML = `
      <div class="title-scrim" aria-hidden="true"></div>
      <div class="title-top">
        <div class="title-emblem" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="44" height="44" fill="none">
            <polygon points="32,4 56,18 56,46 32,60 8,46 8,18" stroke="rgba(226,232,240,0.65)" stroke-width="1.8" />
            <polygon points="32,13 48,22.5 48,41.5 32,51 16,41.5 16,22.5" stroke="#d4af37" stroke-width="1.6" />
            <circle cx="32" cy="32" r="7" stroke="#e2e8f0" stroke-width="1.8" />
            <circle cx="32" cy="32" r="2.4" fill="#d4af37" />
          </svg>
        </div>
        <div class="title-eyebrow">PRECISION METAL ARENA</div>
        <h1 class="title-logo">X-BLADE</h1>
      </div>

      <div class="title-bottom">
        <div class="title-tap-prompt">TAP TO START</div>
        <div class="title-ver">VER 1.0</div>
      </div>
    `;

    const triggerStart = (): void => {
      if (this.root.classList.contains('hidden')) return;
      callbacks.onStart();
    };

    this.root.addEventListener('click', triggerStart);
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerStart();
      }
    });

    container.appendChild(this.root);
  }

  public setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }
}
