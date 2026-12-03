import type { SVGProps } from "react"
import { cn } from "@/lib/utils"
import { TETHER_PANEL_OUTLINE, TETHER_PANEL_LEFT_DIVIDER } from "@/lib/tether-panel-icon.mjs"

export const TETHER_NAV_ICON_CLASS = "size-[var(--tether-icon-nav,1.125rem)]"

export const TETHER_TOOLBAR_ICON_CLASS = "size-4"

type TetherIconProps = SVGProps<SVGSVGElement> & {
  strokeWidth?: number
}

function TetherSvg({
  className,
  strokeWidth = 1.75,
  children,
  ...props
}: TetherIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("lucide shrink-0", className)}
      {...props}
    >
      {children}
    </svg>
  )
}

export function TetherPanelLeftIcon(props: TetherIconProps) {
  return (
    <TetherSvg {...props}>
      <path d={TETHER_PANEL_OUTLINE} />
      <path d={TETHER_PANEL_LEFT_DIVIDER} />
    </TetherSvg>
  )
}

export function TetherPanelRightIcon(props: TetherIconProps) {
  return (
    <TetherSvg {...props}>
      <path d={TETHER_PANEL_OUTLINE} />
      <path d="M15 4v16" />
    </TetherSvg>
  )
}

export function TetherTerminalIcon(props: TetherIconProps) {
  return (
    <TetherSvg {...props}>
      <path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 4 4 4-4 4m7 0h5" />
    </TetherSvg>
  )
}

export function TetherFolderCloseIcon(props: TetherIconProps) {
  return (
    <TetherSvg {...props}>
      <path d="M20 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2Z" />
      <path d="M6 11h12" />
    </TetherSvg>
  )
}

export function TetherFolderOpenIcon(props: TetherIconProps) {
  return (
    <TetherSvg {...props}>
      <path
        d="M2 18l2.5-6.7A2 2 0 0 1 6.4 10H21a1 1 0 0 1 1 1.2l-2.1 7.3A2 2 0 0 1 18 20H4a2 2 0 0 1-2-2Z"
        fill="currentColor"
        opacity={0.16}
        stroke="none"
      />
      <path d="M2 18V6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2M2 18l2.5-6.7A2 2 0 0 1 6.4 10H21a1 1 0 0 1 1 1.2l-2.1 7.3A2 2 0 0 1 18 20H4a2 2 0 0 1-2-2Z" />
    </TetherSvg>
  )
}

export function TetherFileIcon(props: TetherIconProps) {
  return (
    <TetherSvg {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6" />
      <path d="M8 12h8m-8 4h5" />
    </TetherSvg>
  )
}
