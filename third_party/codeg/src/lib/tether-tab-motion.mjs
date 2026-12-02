export const TAB_MOTION_EASE = /** @type {const} */ ([0.22, 1, 0.36, 1])
export const TAB_MOTION_MS = 150
export const TAB_MOTION_EASING = 'cubic-bezier(' + TAB_MOTION_EASE.join(', ') + ')'
export function tabLayoutTransition(/** @type {boolean | null} */ reducedMotion) {
  return { layout: { duration: reducedMotion ? 0 : 0.12, ease: TAB_MOTION_EASE } }
}

// Match the native DSH workspace sidebar's row glide.
export const FOLD_MOTION_MS = 200
export const FOLD_MOTION_EASE = 'ease-out'

export const TAB_MOTION_CSS = `
  :is(.tether-tab-strip, .tether-tabbar) {
    --ease-physics: ${TAB_MOTION_EASING};
    --tether-tab-duration: ${TAB_MOTION_MS}ms;
    --tether-tab-width: 12rem;
    --tether-tab-top-radius: var(--radius, 0.625rem);
    --tether-tab-corner: 0.5rem;
    --tether-tab-corner-inner: 0.4375rem;
    display: flex;
    min-width: 0;
    overflow: hidden;
    padding-top: 0.375rem;
    box-sizing: border-box;
  }
  .tether-tab-strip-items {
    box-sizing: border-box;
    display: flex;
    min-width: 0;
    overflow: hidden;
    isolation: isolate;
    padding-inline: var(--tether-tab-corner);
  }
  .browser-tab-item {
    position: relative;
    flex: 0 1 var(--tether-tab-width);
    min-width: 0;
  }
  .browser-tab-content {
    box-sizing: border-box;
    display: flex;
    position: relative;
    align-items: center;
    width: 100%;
    height: 100%;
    overflow: hidden;
    gap: 0.375rem;
    padding: 0 0.5rem 0.375rem;
    border-radius: var(--tether-tab-top-radius) var(--tether-tab-top-radius) 0 0;
    font-size: 0.75rem;
    line-height: 1rem;
  }
  .browser-tab-item[data-active="true"] .browser-tab-content {
    padding-right: 1.5rem;
  }
  .browser-tab-follow-clip {
    display: flex;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    gap: inherit;
  }
  .browser-tab-follow {
    display: flex;
    align-items: center;
    gap: inherit;
    width: 100%;
    min-width: 0;
  }
  .browser-tab-label {
    --tether-tab-label-mask: linear-gradient(to right, #000 calc(100% - 0.75rem), transparent);
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    padding-right: 0.75rem;
    box-sizing: border-box;
    -webkit-mask-image: var(--tether-tab-label-mask);
    mask-image: var(--tether-tab-label-mask);
  }
  .browser-tab-item:not([data-active="true"]) .browser-tab-content:hover .browser-tab-label {
    --tether-tab-label-mask: linear-gradient(to right, #000 calc(100% - 1.75rem), transparent calc(100% - 1rem));
  }
  .browser-tab-item:not([data-active="true"]) .browser-tab-content:hover .browser-tab-follow-clip {
    clip-path: inset(0 1rem 0 0);
  }
  .browser-tab-close {
    position: absolute;
    top: 0;
    right: 0.5rem;
    bottom: 0.375rem;
    margin-block: auto;
    display: grid;
    place-items: center;
    width: 1rem;
    height: 1rem;
    padding: 0;
    border: 0;
    border-radius: 50%;
    color: inherit;
    background: transparent;
  }
  .browser-tab-close:hover {
    background: var(--tether-tab-close-hover, color-mix(in oklab, var(--foreground) 10%, transparent));
  }
  .browser-tab-seat {
    position: absolute;
    inset: auto 0 0;
    height: var(--tether-tab-corner);
    pointer-events: none;
    opacity: 0;
  }
  .browser-tab-item[data-active="true"] .browser-tab-seat {
    opacity: 1;
  }
  .browser-tab-seat::before,
  .browser-tab-seat::after {
    --tether-tab-seat-mask: radial-gradient(circle at var(--tab-seat-origin),
      transparent var(--tether-tab-corner-inner), #000 var(--tether-tab-corner));
    content: "";
    position: absolute;
    bottom: 0;
    width: var(--tether-tab-corner);
    height: var(--tether-tab-corner);
    background-color: var(--tether-tab-surface, var(--background));
    -webkit-mask-image: var(--tether-tab-seat-mask);
    mask-image: var(--tether-tab-seat-mask);
  }
  .browser-tab-seat::before {
    left: calc(-1 * var(--tether-tab-corner));
    --tab-seat-origin: top left;
  }
  .browser-tab-seat::after {
    right: calc(-1 * var(--tether-tab-corner));
    --tab-seat-origin: top right;
  }
  @media (prefers-reduced-motion: no-preference) {
    .tether-tab-reveal { animation: tether-tab-reveal ${TAB_MOTION_MS}ms ${TAB_MOTION_EASING}; }
    .tether-dock-enter { animation: tether-dock-reveal ${TAB_MOTION_MS}ms ${TAB_MOTION_EASING}; }
    .tether-dock-grip > span { transition: opacity ${TAB_MOTION_MS}ms ${TAB_MOTION_EASING}; }
    .browser-tab-seat {
      transition: opacity var(--tether-tab-duration) ease;
    }
  }
  @keyframes tether-tab-reveal { from { opacity: 0; } }
  @keyframes tether-dock-reveal { from { opacity: 0; transform: translateY(6px); } }
`
