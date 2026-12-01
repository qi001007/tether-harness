import { TAB_MOTION_EASING, TAB_MOTION_MS } from '../../../third_party/codeg/src/lib/tether-tab-motion.mjs'

// Single-source Design Tokens aligned with Owner UI Design & Codeg visual scales.
export const TYPOGRAPHY_SCALE = Object.freeze({
  fontSans: '"Inter Variable", system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
  fontMono: '"JetBrains Mono Variable", "Geist Mono Variable", ui-monospace, SFMono-Regular, Consolas, monospace',
  xs: '11px',
  sm: '12.5px',
  base: '13.5px',
  titleSm: '15px',
  titleLg: '18px',
  lineHeights: Object.freeze({
    xs: 1.4,
    sm: 1.45,
    base: 1.5,
    titleSm: 1.35,
    titleLg: 1.3
  }),
  weights: Object.freeze({
    body: 400,
    medium: 500,
    semibold: 600,
    bold: 650
  }),
  tabularNums: 'tabular-nums'
})

export const ICON_METRICS = Object.freeze({
  viewBox: '0 0 24 24',
  strokeWidth: 1.75,
  strokeForSize(size = 16) {
    if (size >= 20) return 1.6
    if (size <= 13) return 2.0
    return 1.75
  },
  sizes: Object.freeze({
    micro: 13,
    control: 15,
    nav: 18,
    entity: 20,
    hero: 24
  })
})

export const SPACING_SCALE = Object.freeze({
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  6: 24,
  8: 32
})

export const RADIUS_SCALE = Object.freeze({
  sm: 6,
  md: 10,
  lg: 16,
  pill: 999
})

export const MOTION_TOKENS = Object.freeze({
  ease: TAB_MOTION_EASING,
  fast: TAB_MOTION_MS + 'ms',
  normal: '200ms'
})

export const FEEDBACK_DURATIONS = Object.freeze({
  success: 2500,
  info: 3000,
  warning: 6000,
  error: 12000
})

export const SURFACE_PALETTES = Object.freeze({
  light: Object.freeze({
    shell: '#F2F4F7',
    sidebar: '#F5F6F8',
    canvas: '#FFFFFF',
    card: '#F8F9FB',
    elevated: 'rgba(255,255,255,0.84)',
    ink: '#101828',
    sub: '#475467',
    mute: '#667085'
  }),
  dark: Object.freeze({
    shell: '#121418',
    sidebar: '#16191F',
    canvas: '#1B1E24',
    card: '#20242C',
    elevated: '#252931',
    ink: '#E6E8EC',
    sub: '#9CA3AF',
    mute: '#6B7280'
  })
})

export const OS_NODE_PALETTE = Object.freeze({
  center: Object.freeze({
    color: '#121418',
    bgLight: '#121418',
    bgDark: '#121418',
    rim: 'rgba(255,255,255,0.22)',
    textLight: '#FFFFFF',
    textDark: '#FFFFFF',
    ink: '#FFFFFF'
  }),
  windows: Object.freeze({
    color: '#2563EB',
    bgLight: 'rgba(37,99,235,0.12)',
    bgDark: 'rgba(59,130,246,0.22)',
    rim: 'rgba(96,165,250,0.38)',
    textLight: '#1E3A8A',
    textDark: '#DBEAFE'
  }),
  linux: Object.freeze({
    color: '#D97706',
    bgLight: 'rgba(217,119,6,0.13)',
    bgDark: 'rgba(245,158,11,0.22)',
    rim: 'rgba(251,191,36,0.38)',
    textLight: '#78350F',
    textDark: '#FEF3C7'
  }),
  mac: Object.freeze({
    color: '#7C3AED',
    bgLight: 'rgba(124,58,237,0.12)',
    bgDark: 'rgba(167,139,250,0.22)',
    rim: 'rgba(196,181,253,0.38)',
    textLight: '#4C1D95',
    textDark: '#EDE9FE'
  }),
  offline: Object.freeze({
    color: '#667085',
    bgLight: 'rgba(102,112,133,0.10)',
    bgDark: 'rgba(107,114,128,0.18)',
    rim: 'rgba(148,163,184,0.28)',
    textLight: '#475467',
    textDark: '#9CA3AF'
  })
})

export const LIQUID_GLASS_STYLE = Object.freeze({
  backdropFilter: 'blur(16px) saturate(165%)',
  WebkitBackdropFilter: 'blur(16px) saturate(165%)',
  boxShadow: '0 10px 28px -6px rgba(16,24,40,0.16), inset 0 1px 0 rgba(255,255,255,0.55)',
  darkBoxShadow: '0 12px 32px -6px rgba(0,0,0,0.42), inset 0 1px 0 rgba(255,255,255,0.14)',
  highlightInset: 'inset 0 1px 0 rgba(255,255,255,0.55)',
  darkHighlightInset: 'inset 0 1px 0 rgba(255,255,255,0.14)',
  border: '1px solid rgba(255,255,255,0.45)',
  darkBorder: '1px solid rgba(255,255,255,0.12)'
})

export const DIALOG_TOKENS = Object.freeze({
  enterMs: 180,
  exitMs: 140,
  enter: '180ms',
  exit: '140ms',
  ease: TAB_MOTION_EASING,
  radius: RADIUS_SCALE.lg,
  cardRadius: RADIUS_SCALE.md,
  controlRadius: RADIUS_SCALE.sm,
  backdropLight: 'rgba(15, 23, 42, 0.42)',
  backdropDark: 'rgba(8, 10, 14, 0.58)',
  backdropFilter: 'blur(6px)',
  lightSurface: 'rgba(255, 255, 255, 0.92)',
  darkSurface: 'rgba(37, 41, 49, 0.92)',
  lightBorder: 'rgba(16, 24, 40, 0.12)',
  darkBorder: 'rgba(255, 255, 255, 0.14)',
  lightHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.72)',
  darkHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.14)',
  lightShadow: '0 24px 60px -12px rgba(16, 24, 40, 0.28), 0 4px 16px rgba(16, 24, 40, 0.10)',
  darkShadow: '0 28px 64px -12px rgba(0, 0, 0, 0.62), 0 4px 16px rgba(0, 0, 0, 0.36)',
  dangerFill: '#dc2626',
  dangerHover: '#b91c1c',
  dangerTextLight: '#b42318',
  dangerTextDark: '#fca5a5'
})

export const DESIGN_TOKENS = Object.freeze({
  typography: TYPOGRAPHY_SCALE,
  icons: ICON_METRICS,
  spacing: SPACING_SCALE,
  radius: RADIUS_SCALE,
  motion: MOTION_TOKENS,
  feedback: FEEDBACK_DURATIONS,
  surfaces: SURFACE_PALETTES,
  osNodes: OS_NODE_PALETTE,
  liquidGlass: LIQUID_GLASS_STYLE,
  dialog: DIALOG_TOKENS
})

export const GLOBAL_SCROLLBAR_CSS = `
  :root {
    --tether-scrollbar-thumb: rgba(15, 23, 42, 0.22);
    --tether-scrollbar-thumb-hover: rgba(15, 23, 42, 0.38);
  }
  [data-ds-dark-theme],
  [data-theme="dark"],
  .dark {
    --tether-scrollbar-thumb: rgba(226, 232, 240, 0.24);
    --tether-scrollbar-thumb-hover: rgba(226, 232, 240, 0.42);
  }
  *, .tether-scroll {
    scrollbar-width: thin;
    scrollbar-color: transparent transparent;
  }
  *:hover, *:focus-within, .tether-scroll:hover, .tether-scroll:focus-within {
    scrollbar-color: var(--tether-scrollbar-thumb) transparent;
  }
  *::-webkit-scrollbar,
  .tether-scroll::-webkit-scrollbar {
    width: 5px;
    height: 5px;
  }
  *::-webkit-scrollbar-track,
  .tether-scroll::-webkit-scrollbar-track {
    background: transparent;
  }
  *::-webkit-scrollbar-thumb,
  .tether-scroll::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    transition: background-color 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  *:hover::-webkit-scrollbar-thumb,
  *:focus-within::-webkit-scrollbar-thumb,
  .tether-scroll:hover::-webkit-scrollbar-thumb,
  .tether-scroll:focus-within::-webkit-scrollbar-thumb {
    background: var(--tether-scrollbar-thumb);
  }
  *::-webkit-scrollbar-thumb:hover,
  .tether-scroll::-webkit-scrollbar-thumb:hover {
    background: var(--tether-scrollbar-thumb-hover);
  }
  *::-webkit-scrollbar-corner,
  .tether-scroll::-webkit-scrollbar-corner {
    background: transparent;
  }
  .tether-sliding-indicator {
    position: absolute;
    left: 0;
    top: 0;
    pointer-events: none;
    border-radius: var(--tether-radius-sm, 6px);
    transition: transform var(--tether-duration-normal, 200ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1)),
      width var(--tether-duration-normal, 200ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1)),
      height var(--tether-duration-normal, 200ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1)),
      opacity var(--tether-duration-fast, 150ms) var(--tether-ease, cubic-bezier(0.22, 1, 0.36, 1));
    will-change: transform;
  }
  @media (prefers-reduced-motion: reduce) {
    .tether-sliding-indicator {
      transition: none;
    }
  }
`

export function injectGlobalScrollbarStyles(doc) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null)
  if (!targetDoc || typeof targetDoc.getElementById !== 'function' || !targetDoc.head) return false
  const styleId = 'tether-global-scrollbar-styles'
  let styleEl = targetDoc.getElementById(styleId)
  if (!styleEl && typeof targetDoc.createElement === 'function') {
    styleEl = targetDoc.createElement('style')
    styleEl.id = styleId
    styleEl.textContent = GLOBAL_SCROLLBAR_CSS
    targetDoc.head.appendChild(styleEl)
    return true
  }
  if (styleEl && styleEl.textContent !== GLOBAL_SCROLLBAR_CSS) {
    styleEl.textContent = GLOBAL_SCROLLBAR_CSS
  }
  return false
}

export function injectDesignTokenVars(rootEl) {
  const target = rootEl || (typeof document !== 'undefined' ? document.documentElement : null)
  const vars = {
    '--tether-font-sans': TYPOGRAPHY_SCALE.fontSans,
    '--tether-font-mono': TYPOGRAPHY_SCALE.fontMono,
    '--tether-text-xs': TYPOGRAPHY_SCALE.xs,
    '--tether-text-sm': TYPOGRAPHY_SCALE.sm,
    '--tether-text-base': TYPOGRAPHY_SCALE.base,
    '--tether-text-title-sm': TYPOGRAPHY_SCALE.titleSm,
    '--tether-text-title-lg': TYPOGRAPHY_SCALE.titleLg,
    '--tether-space-1': SPACING_SCALE[1] + 'px',
    '--tether-space-2': SPACING_SCALE[2] + 'px',
    '--tether-space-3': SPACING_SCALE[3] + 'px',
    '--tether-space-4': SPACING_SCALE[4] + 'px',
    '--tether-space-6': SPACING_SCALE[6] + 'px',
    '--tether-space-8': SPACING_SCALE[8] + 'px',
    '--tether-radius-sm': RADIUS_SCALE.sm + 'px',
    '--tether-radius-md': RADIUS_SCALE.md + 'px',
    '--tether-radius-lg': RADIUS_SCALE.lg + 'px',
    '--tether-radius-pill': RADIUS_SCALE.pill + 'px',
    '--tether-ease': MOTION_TOKENS.ease,
    '--tether-duration-fast': MOTION_TOKENS.fast,
    '--tether-duration-normal': MOTION_TOKENS.normal,
    '--tether-dialog-enter': DIALOG_TOKENS.enter,
    '--tether-dialog-exit': DIALOG_TOKENS.exit,
    '--tether-feedback-success': FEEDBACK_DURATIONS.success + 'ms',
    '--tether-feedback-info': FEEDBACK_DURATIONS.info + 'ms',
    '--tether-feedback-warning': FEEDBACK_DURATIONS.warning + 'ms',
    '--tether-feedback-error': FEEDBACK_DURATIONS.error + 'ms',
    '--tether-icon-stroke': String(ICON_METRICS.strokeWidth),
    '--tether-glass-blur': LIQUID_GLASS_STYLE.backdropFilter
  }
  if (target && target.style && typeof target.style.setProperty === 'function') {
    for (const [name, value] of Object.entries(vars)) {
      target.style.setProperty(name, value)
    }
  }
  injectGlobalScrollbarStyles(target && target.ownerDocument ? target.ownerDocument : undefined)
  return vars
}
