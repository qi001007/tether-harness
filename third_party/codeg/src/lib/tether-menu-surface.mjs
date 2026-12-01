// Shared Tether glass for shell overlays and CodeG menus. Only the tint
// is translucent. Menus use a lighter tint than persistent shell overlays
// so the blurred content reads behind the CodeG elevation and edge.
export const GLASS_SURFACE = Object.freeze({
  backdropFilter: 'blur(18px) saturate(160%)',
  menuBackdropFilter: 'blur(14px) saturate(160%)',
  lightTint: '255, 255, 255',
  darkTint: '37, 41, 49',
  lightOverlayAlpha: 0.86,
  darkOverlayAlpha: 0.84,
  lightMenuAlpha: 0.28,
  darkMenuAlpha: 0.42,
  lightBorder: 'rgba(16, 24, 40, 0.10)',
  darkBorder: 'rgba(255, 255, 255, 0.10)',
  lightHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.65)',
  darkHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.12)'
})

// Keep CodeG's shadow-2xl elevation and 2px ring as the menu edge; layer the
// shared glass texture (blur + translucent fill + inset highlight) on top.
export const MENU_SURFACE_CSS = `
  :root { --tether-toolbar-ink: #667085; }
  :is(.dark, [data-ds-dark-theme]) { --tether-toolbar-ink: #9ca3af; }
  .tether-toolbar-tone { color: var(--tether-toolbar-ink); }
  .tether-menu-surface {
    --tether-menu-danger: #991b1b;
    --tether-menu-hover: rgba(16, 24, 40, 0.08);
    background: rgba(${GLASS_SURFACE.lightTint}, ${GLASS_SURFACE.lightMenuAlpha});
    color: #101828;
    border: 1px solid ${GLASS_SURFACE.lightBorder};
    border-radius: 10px;
    -webkit-backdrop-filter: ${GLASS_SURFACE.menuBackdropFilter};
    backdrop-filter: ${GLASS_SURFACE.menuBackdropFilter};
    box-shadow: ${GLASS_SURFACE.lightHighlight},
      0 25px 50px -12px rgba(0, 0, 0, 0.25),
      0 2px 8px rgba(16, 24, 40, 0.16);
  }
  :is(.dark, [data-ds-dark-theme]) .tether-menu-surface {
    --tether-menu-danger: #fecaca;
    --tether-menu-hover: rgba(255, 255, 255, 0.10);
    background: rgba(${GLASS_SURFACE.darkTint}, ${GLASS_SURFACE.darkMenuAlpha});
    color: #e6e8ec;
    border-color: ${GLASS_SURFACE.darkBorder};
    box-shadow: ${GLASS_SURFACE.darkHighlight},
      0 25px 50px -12px rgba(0, 0, 0, 0.58),
      0 2px 8px rgba(0, 0, 0, 0.35);
  }
  .tether-menu-surface [data-variant="destructive"] {
    color: var(--tether-menu-danger);
  }
`
