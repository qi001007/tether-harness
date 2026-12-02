export const EXPLORER_TREE_CSS = `.tether-explorer-tree, .tether-explorer-entry-name {
  font-family: system-ui, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  font-size: 14px;
  font-weight: 400;
}
.tether-explorer-entry-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tether-explorer-tree {
  --tether-tree-indent: 14px;
  --tether-tree-inset: 6px;
  --tether-tree-row-height: 26px;
  color: var(--foreground, var(--dsw-alias-label-primary, #171717));
}

.tether-explorer-tree-row,
.tether-explorer-tree-header {
  width: 100%;
  min-width: 0;
  height: var(--tether-tree-row-height);
  line-height: var(--tether-tree-row-height);
  padding-block: 0;
  gap: 7px;
  border-radius: var(--tether-radius-control, 6px);
  white-space: nowrap;
  contain: layout style;
}

.tether-explorer-tree-row {
  overflow: hidden;
}

.tether-explorer-tree-row[aria-selected="true"],
[aria-selected="true"] > .tether-explorer-tree-row {
  background: var(--accent, var(--tether-tree-selected, rgba(127,127,127,.14)));
}

.tether-explorer-tree-chevron {
  width: 18px;
  height: 14px;
  flex: 0 0 18px;
}

.tether-explorer-tree-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--muted-foreground, var(--dsw-alias-label-secondary, #60656c));
}

.tether-explorer-tree [data-slot="file-tree-name"] {
  font: inherit;
  min-width: 0;
  flex-shrink: 1;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tether-explorer-tree-button {
  display: flex;
  align-items: center;
  padding-inline: calc(var(--tether-tree-depth, 0) * var(--tether-tree-indent) + var(--tether-tree-inset)) 6px;
  border: 0;
  text-align: left;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.tether-explorer-tree-button [data-slot="file-tree-name"] { flex: 1; }
.tether-explorer-tree-button .tether-tree-bytes { font-size: 11px; color: var(--dsw-alias-label-tertiary, #666); }
.tether-explorer-tree-chevron { transition: transform var(--tether-motion-fast, 140ms) ease; }
@media (prefers-reduced-motion: reduce) { .tether-explorer-tree-chevron { transition: none; } }`
