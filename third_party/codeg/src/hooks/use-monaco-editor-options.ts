"use client"

import { useMemo } from "react"
import type { editor } from "monaco-editor"
import { useEditorFont, useZoomLevel } from "@/hooks/use-appearance"
import { editorTypography } from "@/lib/monaco-theme-data"

export function useMonacoEditorOptions() {
  const { zoomLevel } = useZoomLevel()
  const {
    editorFontStack,
    editorFontSize,
    editorLigatures,
    editorWordWrap,
    setEditorWordWrap,
  } = useEditorFont()
  const baseOptions = useMemo<editor.IEditorOptions>(
    () => ({
      automaticLayout: true,
      ...editorTypography(editorFontStack, editorFontSize, zoomLevel, editorLigatures, editorWordWrap),
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
    }),
    [editorFontStack, editorFontSize, zoomLevel, editorLigatures, editorWordWrap]
  )
  return { baseOptions, editorWordWrap, setEditorWordWrap }
}
