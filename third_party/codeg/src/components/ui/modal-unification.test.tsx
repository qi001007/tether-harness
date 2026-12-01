import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"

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
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { ConfirmModalHost } from "@/components/ui/confirm-modal-provider"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  requestConfirm,
  requestPrompt,
  resetModalBridgeForTests,
} from "@/lib/modal-bridge"

function walkTsFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      walkTsFiles(full, acc)
    } else if (
      /\.(ts|tsx|js|jsx|mjs)$/.test(name) &&
      !name.includes(".test.")
    ) {
      acc.push(full)
    }
  }
  return acc
}

describe("CodeG modal & menu surface unification", () => {
  afterEach(() => {
    resetModalBridgeForTests()
  })

  it("renders AlertDialog with liquid-glass surface, 16px outer radius, 6px buttons, left title, right actions, and physics timing", () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>归档会话</AlertDialogTitle>
            <AlertDialogDescription>
              归档后可在 DSH 恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction variant="secondary">归档会话</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    )

    const overlay = document.querySelector("[data-slot=alert-dialog-overlay]")!
    const content = document.querySelector("[data-slot=alert-dialog-content]")!
    const header = document.querySelector("[data-slot=alert-dialog-header]")!
    const footer = document.querySelector("[data-slot=alert-dialog-footer]")!
    const cancel = screen.getByRole("button", { name: "取消" })
    const action = screen.getByRole("button", { name: "归档会话" })

    expect(overlay.className).toContain("bg-black/24")
    expect(overlay.className).toContain("dark:bg-black/44")
    expect(overlay.className).toContain("backdrop-blur-[2px]")
    expect(overlay.className).not.toContain("bg-black/80")
    expect(overlay.className).not.toContain("duration-100")

    expect(content).toHaveClass("tether-dialog-surface", "rounded-2xl")
    expect(content.className).not.toContain("rounded-4xl")
    expect(content.className).not.toContain("duration-100")
    expect(content.className).toContain("duration-[180ms]")
    expect(content.className).toContain("cubic-bezier(0.22,1,0.36,1)")

    expect(header.className).toContain("place-items-start")
    expect(header.className).toContain("text-left")
    expect(footer.className).toContain("justify-end")

    expect(cancel).toHaveClass("rounded-md")
    expect(action).toHaveClass("rounded-md")
    expect(action).toHaveAttribute("data-variant", "secondary")
  })

  it("renders Dialog with tether-dialog-surface, 16px radius, physics easing, and 6px footer buttons", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名</DialogTitle>
            <DialogDescription>输入新名称</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline">取消</Button>
            <Button>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )

    const overlay = document.querySelector("[data-slot=dialog-overlay]")!
    const content = document.querySelector("[data-slot=dialog-content]")!
    const footer = document.querySelector("[data-slot=dialog-footer]")!

    expect(overlay.className).toContain("bg-black/24")
    expect(overlay.className).toContain("dark:bg-black/44")
    expect(overlay.className).toContain("backdrop-blur-[2px]")
    expect(overlay.className).not.toContain("bg-black/80")
    expect(content).toHaveClass("tether-dialog-surface", "rounded-2xl")
    expect(content.className).not.toContain("rounded-4xl")
    expect(content.className).toContain("duration-[180ms]")
    expect(footer.className).toContain("[&_[data-slot=button]]:rounded-md")
  })

  it("defines translucent liquid glass tokens for .tether-dialog-surface in light and dark themes", () => {
    const css = readFileSync(
      join(process.cwd(), "src", "app", "globals.css"),
      "utf8"
    )
    const start = css.indexOf(".tether-dialog-surface {")
    const end = css.indexOf("@media (prefers-reduced-motion: reduce)", start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const block = css.slice(start, end)
    expect(block).toContain("blur(24px) saturate(180%)")
    expect(block).toContain("color-mix(in oklab, var(--background) 70%, transparent)")
    expect(block).toContain("color-mix(in oklab, var(--popover) 66%, transparent)")
    expect(block).not.toContain("#1b1e24 12%")
  })

  it("keeps SelectContent, PopoverContent, DropdownMenuContent, and Command unified on glass surface and shared motion tokens", () => {
    render(
      <>
        <Select open defaultValue="a">
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Option A</SelectItem>
          </SelectContent>
        </Select>
        <Popover open>
          <PopoverTrigger>Open</PopoverTrigger>
          <PopoverContent>
            <Command>
              <CommandInput placeholder="Filter" />
              <CommandList>
                <CommandItem>Item 1</CommandItem>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        <DropdownMenu open>
          <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Action</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )

    const select = document.querySelector("[data-slot=select-content]")!
    const selectItem = document.querySelector("[data-slot=select-item]")!
    const popover = document.querySelector("[data-slot=popover-content]")!
    const command = document.querySelector("[data-slot=command]")!
    const dropdown = document.querySelector("[data-slot=dropdown-menu-content]")!

    for (const surface of [select, popover, dropdown]) {
      expect(surface).toHaveClass("tether-menu-surface")
      expect(surface.className).not.toContain("duration-100")
      expect(surface.className).toContain("--tether-motion-normal")
      expect(surface.className).toContain("--tether-ease")
    }
    expect(selectItem.className).toContain("rounded-[var(--tether-radius-control)]")
    expect(command.className).toContain("bg-transparent")
    expect(command.className).not.toContain("bg-popover")
  })

  it("resolves queued requestConfirm and requestPrompt sequentially via ConfirmModalHost", async () => {
    render(<ConfirmModalHost labels={{ confirm: "确认", cancel: "取消" }} />)

    let confirmPromise!: Promise<boolean>
    let promptPromise!: Promise<string | null>
    act(() => {
      confirmPromise = requestConfirm({
        title: "关闭未保存文件？",
        description: "更改将会丢失。",
        confirmLabel: "关闭",
        variant: "destructive",
      })
      promptPromise = requestPrompt({
        title: "输入服务端目录路径",
        defaultValue: "/workspace",
      })
    })

    expect(screen.getByRole("alertdialog")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "关闭" })).toHaveAttribute(
      "data-variant",
      "destructive"
    )
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
    await expect(confirmPromise).resolves.toBe(true)

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument())
    const input = screen.getByRole("textbox")
    expect(input).toHaveValue("/workspace")
    fireEvent.change(input, { target: { value: "/srv/repo" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await expect(promptPromise).resolves.toBe("/srv/repo")
  })

  it("has zero bare window.confirm / window.alert / window.prompt calls in CodeG src business code", () => {
    const srcRoot = join(process.cwd(), "src")
    const hits: string[] = []
    for (const file of walkTsFiles(srcRoot)) {
      const content = readFileSync(file, "utf8")
      const lines = content.split(/\r?\n/)
      lines.forEach((line, idx) => {
        if (/\bwindow\.(confirm|alert|prompt)\s*\(/.test(line)) {
          hits.push(`${file}:${idx + 1}: ${line.trim()}`)
        }
      })
    }
    expect(hits).toEqual([])
  })
})
