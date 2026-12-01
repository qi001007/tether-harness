"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  getModalBridgeSnapshot,
  registerModalHost,
  resolveActiveModal,
  subscribeModalBridge,
} from "@/lib/modal-bridge"

export interface ConfirmModalLabels {
  confirm?: string
  cancel?: string
}

function defaultLabels(): Required<ConfirmModalLabels> {
  const isZh =
    typeof document !== "undefined" &&
    document.documentElement.lang.toLowerCase().startsWith("zh")
  return isZh
    ? { confirm: "确认", cancel: "取消" }
    : { confirm: "Confirm", cancel: "Cancel" }
}

export function ConfirmModalHost({ labels }: { labels?: ConfirmModalLabels }) {
  const snapshot = React.useSyncExternalStore(
    subscribeModalBridge,
    getModalBridgeSnapshot,
    getModalBridgeSnapshot
  )
  const [promptValue, setPromptValue] = React.useState("")
  const composingRef = React.useRef(false)
  const fallback = defaultLabels()
  const defaultConfirm = labels?.confirm ?? fallback.confirm
  const defaultCancel = labels?.cancel ?? fallback.cancel

  React.useEffect(() => registerModalHost(), [])

  const active = snapshot.active
  React.useEffect(() => {
    if (active?.kind === "prompt") {
      setPromptValue(active.options.defaultValue ?? "")
    }
  }, [active])

  if (!active) return null

  if (active.kind === "confirm") {
    const { title, description, confirmLabel, cancelLabel, variant } =
      active.options
    return (
      <AlertDialog
        open={snapshot.open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) resolveActiveModal(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{title}</AlertDialogTitle>
            {description ? (
              <AlertDialogDescription>{description}</AlertDialogDescription>
            ) : (
              <AlertDialogDescription className="sr-only">
                {title}
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => resolveActiveModal(false)}>
              {cancelLabel ?? defaultCancel}
            </AlertDialogCancel>
            <AlertDialogAction
              variant={variant ?? "default"}
              onClick={() => resolveActiveModal(true)}
            >
              {confirmLabel ?? defaultConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )
  }

  const { title, description, placeholder, confirmLabel, cancelLabel } =
    active.options
  return (
    <Dialog
      open={snapshot.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) resolveActiveModal(null)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? (
            <DialogDescription>{description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">
              {title}
            </DialogDescription>
          )}
        </DialogHeader>
        <Input
          value={promptValue}
          placeholder={placeholder}
          onChange={(e) => setPromptValue(e.target.value)}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onKeyDown={(e) => {
            if (composingRef.current || e.nativeEvent.isComposing) return
            if (e.key === "Enter") {
              e.preventDefault()
              resolveActiveModal(promptValue)
            }
          }}
          autoFocus
        />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="rounded-md"
            onClick={() => resolveActiveModal(null)}
          >
            {cancelLabel ?? defaultCancel}
          </Button>
          <Button
            type="button"
            className="rounded-md"
            onClick={() => resolveActiveModal(promptValue)}
          >
            {confirmLabel ?? defaultConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function LocalizedConfirmModalHost() {
  const tCommon = useTranslations("Folder.common")
  return (
    <ConfirmModalHost
      labels={{
        confirm: tCommon("confirm"),
        cancel: tCommon("cancel"),
      }}
    />
  )
}

export function ConfirmModalProvider({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <>
      {children}
      <LocalizedConfirmModalHost />
    </>
  )
}
