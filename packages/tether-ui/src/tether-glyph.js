import { ICON_METRICS } from './design-tokens.js'
import { AGENT_ICONS } from './agent-icons.js'
import { TETHER_PANEL_OUTLINE, TETHER_PANEL_LEFT_DIVIDER } from '../../../third_party/codeg/src/lib/tether-panel-icon.mjs'

// 24px stroke icons shared by the Tether shell and target file picker.
const GLOBE_PATH = 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0ZM2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20Z'
const FOLDER_PATH = 'M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2Z'
const OPEN_FOLDER_PATH = 'M2 18V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2M2 18l2.5-6.7A2 2 0 0 1 6.4 10H21a1 1 0 0 1 1 1.2l-2.1 7.3A2 2 0 0 1 18 20H4a2 2 0 0 1-2-2Z'
const FILE_PATH = 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6'
const CHEVRON_LEFT_PATH = 'm15 18-6-6 6-6'
const CHEVRON_RIGHT_PATH = 'm9 18 6-6-6-6'

const TETHER_GLYPHS = {
  workspace: [FOLDER_PATH, 'M12 11v5m4-5v5'],
  files: [OPEN_FOLDER_PATH],
  devices: [GLOBE_PATH],
  shield: ['M12 22s7-2.5 9-8V5l-9-3-9 3v9c2 5.5 9 8 9 8Z'],
  gear: [
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
    'M10 2h4l.6 2.6 1.7.7 2.2-1.4 2.8 2.8-1.4 2.2.7 1.7L23 11v2l-2.4.4-.7 1.7 1.4 2.2-2.8 2.8-2.2-1.4-1.7.7L14 22h-4l-.6-2.6-1.7-.7-2.2 1.4-2.8-2.8 1.4-2.2-.7-1.7L1 13v-2l2.4-.4.7-1.7-1.4-2.2 2.8-2.8 2.2 1.4 1.7-.7L10 2Z'
  ],
  user: ['M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2', 'M16 7a4 4 0 1 0-8 0 4 4 0 0 0 8 0Z'],
  monitor: ['M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z', 'M8 21h8m-4-4v4'],
  apps: ['M4 3h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', 'M16 3h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', 'M4 15h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z', 'M16 15h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1Z'],
  bot: ['M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM2 14h2m16 0h2m-7-1v2m-6-2v2'],
  chat: ['M21 15a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z', 'M7 8h10M7 12h7'],
  refresh: ['M20 7a9 9 0 1 0 1 8m0-12v5h-5'],
  stop: [{ d: 'M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z', fill: 'currentColor', stroke: 'none' }],
  eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z', 'M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z'],
  pencil: ['m15 5 4 4M4 16 16.5 3.5a2.8 2.8 0 0 1 4 4L8 20l-5 1Z'],
  camera: ['M4 6h4l2-3h4l2 3h4a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z', 'M16 13a4 4 0 1 0-8 0 4 4 0 0 0 8 0Z'],
  trash: ['M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M5 6l1 13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7'],
  arrowUp: ['M12 19V5m-7 7 7-7 7 7'],
  download: ['M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3'],
  back: [CHEVRON_LEFT_PATH],
  forward: [CHEVRON_RIGHT_PATH],
  transfer: ['M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0Z', 'M6 9h11m-3-3 3 3-3 3m4 3H7m3-3-3 3 3 3'],
  link: ['M10 13a4 4 0 0 0 6 .5l4-4a4 4 0 0 0-5.7-5.7l-2.4 2.4m2.1 4.8a4 4 0 0 0-6-.5l-4 4a4 4 0 0 0 5.7 5.7l2.4-2.4'],
  search: ['M19 11a8 8 0 1 0-16 0 8 8 0 0 0 16 0Zm-2.3 5.7L21 21'],
  save: ['M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2ZM7 3v6h9V3M7 21v-7h10v7'],
  plus: ['M12 5v14M5 12h14'],
  close: ['M6 6l12 12M18 6 6 18'],
  chevronDown: ['m6 9 6 6 6-6'],
  table: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm-2 6h20m-13 0v10m6-10v10'],
  plainText: ['M4 6h16M4 12h16M4 18h10'],
  chevronRight: [CHEVRON_RIGHT_PATH],
  chevronLeft: [CHEVRON_LEFT_PATH],
  think: [
    'M20 4c2 2-.4 7.1-4.7 11.3S6 22 4 20s.4-7.1 4.7-11.3S18 2 20 4Z',
    'M4 4c2-2 7.1.4 11.3 4.7S22 18 20 20s-7.1-.4-11.3-4.7S2 6 4 4Z',
    { d: 'M12 12h.01', strokeWidth: 2.5 }
  ],
  tool: ['M5 9h14M4 15h14M11 3 7 21m10-18-4 18'],
  folderPlus: [FOLDER_PATH, 'M12 10v6m-3-3h6'],
  filePlus: [FILE_PATH, 'M12 11v6m-3-3h6'],
  file: [FILE_PATH, 'M8 12h8m-8 4h5'],
  folderOpen: [
    { d: 'M2 18l2.5-6.7A2 2 0 0 1 6.4 10H21a1 1 0 0 1 1 1.2l-2.1 7.3A2 2 0 0 1 18 20H4a2 2 0 0 1-2-2Z', fill: 'currentColor', opacity: 0.16, stroke: 'none' },
    OPEN_FOLDER_PATH
  ],
  folderClose: [FOLDER_PATH, 'M6 11h12'],
  terminal: ['M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 4 4 4-4 4m7 0h5'],
  globe: [GLOBE_PATH],
  swap: ['M17 3l4 4-4 4M21 7H3m4 6-4 4 4 4M3 17h18'],
  panelLeft: [TETHER_PANEL_OUTLINE, TETHER_PANEL_LEFT_DIVIDER],
  expand: ['M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5'],
  shrink: ['M3 8h5V3m8 0v5h5M8 21v-5H3m18 0h-5v5'],
  zoomIn: ['M19 11a8 8 0 1 0-16 0 8 8 0 0 0 16 0Zm-2.3 5.7L21 21', 'M11 8v6M8 11h6'],
  zoomOut: ['M19 11a8 8 0 1 0-16 0 8 8 0 0 0 16 0Zm-2.3 5.7L21 21', 'M8 11h6'],
  rotateCw: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'],
  flipH: ['M12 3v18', 'M16 7l5 5-5 5V7Z', 'M8 7l-5 5 5 5V7Z'],
  maximize: ['M8 3H5a2 2 0 0 0-2 2v3', 'M21 8V5a2 2 0 0 0-2-2h-3', 'M3 16v3a2 2 0 0 0 2 2h3', 'M16 21h3a2 2 0 0 0 2-2v-3'],
  copy: ['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z', 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
  osWindows: [
    'M3.5 4.5 11 3.4v7.8H3.5V4.5Z',
    'M12.8 3.2 20.5 2.2v9h-7.7v-8Z',
    'M3.5 12.8H11v7.8l-7.5-1.1v-6.7Z',
    'M12.8 12.8h7.7v9l-7.7-1.1v-7.9Z'
  ],
  osLinux: [
    'M12 3c-2.6 0-4.2 1.8-4.2 4.3 0 1.4-.5 2.4-1.6 4-.9 1.3-1.4 2.7-1.2 4.2.3 2.1 2.2 3.5 7 3.5s6.7-1.4 7-3.5c.2-1.5-.3-2.9-1.2-4.2-1.1-1.6-1.6-2.6-1.6-4C16.2 4.8 14.6 3 12 3Z',
    'M8.6 18.6c-.4-2.8.8-5.6 3.4-5.6s3.8 2.8 3.4 5.6',
    'M10.3 8.4 12 9.8l1.7-1.4',
    { d: 'M10.2 6.6h.01', strokeWidth: 2.1 },
    { d: 'M13.8 6.6h.01', strokeWidth: 2.1 },
    'M8.2 19.2 7 21h3',
    'M15.8 19.2 17 21h-3'
  ],
  osMac: [
    'M12.2 6.1c.2-1.8 1.6-3.1 3.4-3.1.1 1.8-1.4 3.1-3.4 3.1Z',
    'M12 7.6c-1.3 0-2.1-.6-3.3-.6-2.5 0-4.4 2.1-4.4 5.2 0 4.1 2.7 8.4 5.1 8.4 1 0 1.6-.6 2.6-.6s1.6.6 2.6.6c1.9 0 3.9-2.4 4.7-4.9-2.2-.9-2.8-3.8-.5-5.3-.9-1.8-2.4-2.8-4.1-2.8-1.1 0-1.9 0-2.7 0Z'
  ]
}

export function createGlyph(React) {
  const h = React.createElement
  const defaultStrokeWidth = typeof ICON_METRICS !== 'undefined' && ICON_METRICS && typeof ICON_METRICS.strokeWidth === 'number'
    ? ICON_METRICS.strokeWidth
    : 1.75
  return function Glyph({ name, size = 16, stroke, className, style }) {
    if (name === 'dsh') {
      return h('span', {
        className, 'aria-hidden': true,
        style: {
          display: 'inline-block', flexShrink: 0, width: size, height: size, backgroundColor: 'currentColor',
          mask: 'url("' + AGENT_ICONS.dsh + '") center / contain no-repeat', ...style
        }
      })
    }
    const parts = Object.hasOwn(TETHER_GLYPHS, name) ? TETHER_GLYPHS[name] : []
    return h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: stroke == null ? defaultStrokeWidth : stroke, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      ...(className ? { className } : {}),
      ...(style ? { style } : {})
    }, parts.map((part, index) => h('path', {
      key: index, ...(typeof part === 'string' ? { d: part } : part)
    })))
  }
}
