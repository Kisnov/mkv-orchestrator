import { Fragment, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";

import type { MediaFileRow } from "../api";
import { getTemplateMismatchMessages } from "../lib/templateMatch";
import { matchesFilter, type FileSelection } from "../state/useFileSelection";
import { fileColumns, type FileColumn, type FileRow } from "./fileColumns";
import { FileName } from "./FileName";
import { SortableColumnHeader, type SortDirection } from "./SortableColumnHeader";

const defaultColumns: FileColumn[] = [fileColumns.codec, fileColumns.audio, fileColumns.subtitles, fileColumns.status];
const toolbarButton = "rounded-md border border-border px-3 py-1.5 hover:bg-selected";
const notice = "flex items-center gap-2 rounded-md border border-warning bg-input px-3 py-2 text-xs text-warning";
const moveKeys = ["ArrowDown", "ArrowUp", "Home", "End"];
const fileColumnWidthKey = "mkvo.web.fileColumnWidth";
const minFileColumnWidth = 160;
const maxFileColumnWidth = 3000;

// Shared by every page's file table; none means the column fills the free space.
function readFileColumnWidth() {
  try {
    const value = Number(localStorage.getItem(fileColumnWidthKey));
    return value >= minFileColumnWidth && value <= maxFileColumnWidth ? value : null;
  } catch {
    return null;
  }
}

export function FileSelectionTable({ title, files, templateFile, selection, columns = defaultColumns, label, warnDiffering = false, matchingAction = true, activePath, onActivate, unavailable, tintRows = false }: {
  title: string;
  files: MediaFileRow[];
  templateFile: MediaFileRow | null;
  selection: FileSelection;
  /** Columns after the file name. */
  columns?: FileColumn[];
  /** Accessible name of the scrolling list. */
  label?: string;
  /** Warn that position-based edits land on other tracks in files that differ from the template. */
  warnDiffering?: boolean;
  /** Offer "Only equal to template". */
  matchingAction?: boolean;
  /** The row whose details the page shows. */
  activePath?: string;
  /** Makes rows pickable by click and from the keyboard: arrows move, Space checks, Enter picks. */
  onActivate?: (path: string) => void;
  /** Why a file cannot be part of this operation right now; it shows unchecked and cannot be checked. */
  unavailable?: (file: MediaFileRow) => string | undefined;
  /** Colour the whole row by its status, not only the status cell. */
  tintRows?: boolean;
}) {
  const detailsId = useId();
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>({ key: "file", direction: "asc" });
  const [expandedPath, setExpandedPath] = useState("");
  const [fileWidth, setFileWidth] = useState(readFileColumnWidth);
  const fileWidthStyle = fileWidth === null ? undefined : { minWidth: fileWidth, maxWidth: "none" };

  function resizeFileColumn(next: number | null) {
    const width = next === null ? null : Math.min(maxFileColumnWidth, Math.max(minFileColumnWidth, Math.round(next)));
    setFileWidth(width);
    try {
      if (width === null) localStorage.removeItem(fileColumnWidthKey);
      else localStorage.setItem(fileColumnWidthKey, String(width));
    } catch {
      // The width lasts for this page only.
    }
  }
  const shiftOnLabel = useRef(false);
  const rowElements = useRef(new Map<string, HTMLTableRowElement>());

  const rows = useMemo(() => {
    const multiplier = sort.direction === "asc" ? 1 : -1;
    const column = columns.find((item) => item.key === sort.key);
    const value = (row: FileRow) => column ? column.sortValue(row) : row.file.fileName;
    return files.map((file, index) => {
      const differences = getTemplateMismatchMessages(file, templateFile);
      const status = file.path === templateFile?.path ? "Template" : differences.length > 0 ? "Warning" : file.status;
      return { file, index, differences, status };
    }).filter((row) => matchesFilter(row.file, selection.filter)).sort((left, right) => {
      const compared = value(left).localeCompare(value(right), undefined, { numeric: true, sensitivity: "base" });
      return compared === 0 ? left.index - right.index : compared * multiplier;
    });
  }, [files, templateFile, sort, columns, selection.filter]);
  const displayedPaths = rows.map((row) => row.file.path);
  const reasons = new Map(files.map((file) => [file.path, unavailable?.(file)] as const).filter(([, reason]) => reason));
  // What the toolbar, ranges and counts work on: the shown rows that can be part of the operation.
  const pickable = displayedPaths.filter((path) => !reasons.has(path));
  const selected = new Set(selection.selectedPaths.filter((path) => !reasons.has(path)));
  const matching = new Set(selection.matchingPaths);
  const selectedDiffering = selection.selectedPaths.filter((path) => selection.differingPaths.has(path)).length;
  const unselectedDiffering = selection.differingPaths.size - selectedDiffering;
  const hiddenSelected = [...selected].filter(selection.isHidden).length;
  const filter = selection.filter;
  // One row is in the tab order: the active one, or the first.
  const focusPath = activePath && displayedPaths.includes(activePath) ? activePath : displayedPaths[0];

  function onRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, path: string) {
    if (event.target !== event.currentTarget) return;
    const index = displayedPaths.indexOf(path);
    if (moveKeys.includes(event.key)) {
      event.preventDefault();
      const target = event.key === "Home" ? 0 : event.key === "End" ? displayedPaths.length - 1 : Math.max(0, Math.min(displayedPaths.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
      onActivate?.(displayedPaths[target]);
      rowElements.current.get(displayedPaths[target])?.focus();
    } else if (event.key === " ") {
      event.preventDefault();
      if (!reasons.has(path)) selection.toggle(path, event.shiftKey, pickable);
    } else if (event.key === "Enter") {
      onActivate?.(path);
    }
  }

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{title}</h2>
          <div aria-live="polite" className="mt-1 text-xs text-muted">{selected.size} of {files.length} selected{filter.trim() ? <span> · {rows.length} shown</span> : null}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input type="search" aria-label="Filter files by name" placeholder="Filter by name" value={filter} onChange={(event) => selection.setFilter(event.target.value)} className="h-8 w-40 rounded-md border border-border bg-input px-2.5 text-xs text-text outline-none placeholder:text-subtle focus:border-accent" />
          <button type="button" className={toolbarButton} onClick={() => selection.setWithin(pickable, pickable)}>Select all</button>
          <button type="button" className={toolbarButton} onClick={() => selection.setWithin(pickable, [])}>Select none</button>
          <button type="button" className={toolbarButton} onClick={() => selection.setWithin(pickable, pickable.filter((path) => !selected.has(path)))}>Invert</button>
          {matchingAction ? <button type="button" className={toolbarButton} onClick={() => selection.setWithin(pickable, pickable.filter((path) => matching.has(path)))}>Only equal to template</button> : null}
        </div>
      </div>
      <div aria-live="polite" className="mt-3 shrink-0 space-y-2 empty:hidden">
        {hiddenSelected > 0 ? (
          <p className={notice}>
            <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
            {hiddenSelected === 1 ? "1 selected file is hidden by the filter and will be included." : `${hiddenSelected} selected files are hidden by the filter and will be included.`}
          </p>
        ) : null}
        {warnDiffering ? <>
          {unselectedDiffering > 0 ? (
            <p className={notice}>
              <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
              {unselectedDiffering === 1 ? "1 file differs from the template and is not selected." : `${unselectedDiffering} files differ from the template and are not selected.`}
            </p>
          ) : null}
          {selectedDiffering > 0 ? (
            <p className={notice}>
              <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />
              {selectedDiffering === 1 ? "1 selected file differs" : `${selectedDiffering} selected files differ`} from the template. Edits go to the track in the same position, which may be a different track there.
            </p>
          ) : null}
        </> : null}
      </div>
      <div className="mt-3 min-h-0 flex-1 overflow-auto" aria-label={label}>
        {/* With row picking the rows are the controls, so it is a grid of selectable rows. */}
        <table role={onActivate ? "grid" : undefined} aria-multiselectable={onActivate ? true : undefined} className="file-info-table file-selection-table border-collapse text-left text-sm">
          <thead className="sticky top-0 bg-card text-xs text-text">
            <tr>
              {[{ key: "file", label: "File" }, ...columns].map(({ key, label: heading }) => (
                <SortableColumnHeader key={key} active={sort.key === key} direction={sort.direction} label={heading} onSort={() => setSort((current) => ({ key, direction: current.key === key && current.direction === "asc" ? "desc" : "asc" }))} className={key === "file" ? "relative" : ""} style={key === "file" ? fileWidthStyle : undefined}>
                  {key === "file" ? <ColumnResizer width={fileWidth} onChange={resizeFileColumn} /> : null}
                </SortableColumnHeader>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && files.length > 0 ? (
              <tr><td colSpan={columns.length + 1} className="border-b border-border px-3 py-3 text-subtle">No file names contain “{filter.trim()}”.</td></tr>
            ) : null}
            {rows.map((row) => {
              const { file, index, differences, status } = row;
              const expanded = expandedPath === file.path;
              const active = onActivate !== undefined && file.path === activePath;
              const checkbox = (
                <input
                  type="checkbox"
                  aria-label={`Select ${file.fileName}`}
                  checked={selected.has(file.path)}
                  disabled={reasons.has(file.path)}
                  // Space on the row checks it, so the row is the single tab stop.
                  tabIndex={onActivate ? -1 : undefined}
                  title={reasons.get(file.path)}
                  onChange={(event) => {
                    const shiftKey = shiftOnLabel.current || (event.nativeEvent as MouseEvent).shiftKey;
                    shiftOnLabel.current = false;
                    selection.toggle(file.path, shiftKey, pickable);
                  }}
                />
              );
              return (
                <Fragment key={file.path}>
                  <tr
                    ref={(element) => { if (element) rowElements.current.set(file.path, element); else rowElements.current.delete(file.path); }}
                    tabIndex={onActivate ? (file.path === focusPath ? 0 : -1) : undefined}
                    aria-current={active ? "true" : undefined}
                    aria-selected={onActivate ? selected.has(file.path) : undefined}
                    onClick={onActivate ? (event) => { if (!(event.target as Element).closest("input, button, label")) onActivate(file.path); } : undefined}
                    onKeyDown={onActivate ? (event) => onRowKeyDown(event, file.path) : undefined}
                    className={[
                      active ? "bg-selected" : "bg-card hover:bg-selected",
                      onActivate ? "cursor-pointer" : "",
                      tintRows && status === "Template" ? "text-template" : tintRows && status === "Warning" ? "text-warning" : "text-text"
                    ].join(" ")}
                  >
                    <td className="border-b border-border px-3 py-2" style={fileWidthStyle}>
                      {onActivate ? (
                        // The name picks the row here, so only the checkbox selects.
                        <div className="flex min-w-0 items-center gap-3">{checkbox}<FileName value={file.fileName} full /></div>
                      ) : (
                        <label
                          className="flex min-w-0 cursor-pointer select-none items-center gap-3"
                          // Shift+click on the name would otherwise extend a text selection.
                          onMouseDown={(event) => { if (event.shiftKey) event.preventDefault(); }}
                          onClickCapture={(event) => { if (!(event.target instanceof HTMLInputElement)) shiftOnLabel.current = event.shiftKey; }}
                        >
                          {checkbox}
                          <FileName value={file.fileName} full />
                        </label>
                      )}
                    </td>
                    {columns.map((column) => column.key === "status" ? (
                      <td key={column.key} className={["border-b border-border px-3 py-2", status === "Template" ? (tintRows ? "" : "text-template") : status === "Warning" ? (tintRows ? "" : "text-warning") : "text-success"].join(" ")}>
                        {status === "Warning" ? (
                          <button type="button" aria-expanded={expanded} aria-controls={`${detailsId}-${index}`} onClick={() => setExpandedPath(expanded ? "" : file.path)} className="inline-flex items-center gap-1 rounded hover:underline">
                            {expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                            Warning ({differences.length})
                          </button>
                        ) : status}
                      </td>
                    ) : (
                      <td key={column.key} className={["border-b border-border px-3 py-2", column.truncate ? "max-w-[15.625rem] truncate" : ""].join(" ")} title={column.truncate ? column.sortValue(row) : undefined}>
                        {column.cell ? column.cell(row) : column.sortValue(row)}
                      </td>
                    ))}
                  </tr>
                  {expanded ? (
                    <tr id={`${detailsId}-${index}`} className="file-selection-details bg-input text-xs">
                      <td colSpan={columns.length + 1} className="border-b border-border px-3 py-2">
                        <div className="font-semibold text-warning">Differs from template</div>
                        <ul className="mt-1 space-y-1 text-muted">
                          {differences.map((difference, position) => (
                            <li key={`${difference.label}-${position}`}>
                              <span className="font-semibold text-text">{difference.label}:</span> {difference.value} <span className="text-subtle">(template: {difference.templateValue})</span>
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Drag, or use the arrow keys, to widen the File column; double-click or Home gives it the free space again. */
function ColumnResizer({ width, onChange }: { width: number | null; onChange: (width: number | null) => void }) {
  const start = useRef({ x: 0, width: 0 });
  return (
    <span
      role="separator"
      aria-label="Resize File column"
      aria-orientation="vertical"
      aria-valuenow={width ?? undefined}
      aria-valuemin={minFileColumnWidth}
      aria-valuemax={maxFileColumnWidth}
      aria-valuetext={width === null ? "Automatic" : `${width} pixels`}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        const header = event.currentTarget.parentElement!.getBoundingClientRect();
        start.current = { x: event.clientX, width: header.width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) onChange(start.current.width + event.clientX - start.current.x);
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onDoubleClick={() => onChange(null)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home") return;
        event.preventDefault();
        // From the rendered width: below the free space the column fills, a smaller width shows no change.
        const current = event.currentTarget.parentElement!.getBoundingClientRect().width;
        onChange(event.key === "Home" ? null : current + (event.key === "ArrowRight" ? 40 : -40));
      }}
      className="absolute inset-y-1 right-0 w-1.5 cursor-col-resize touch-none rounded bg-border hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
    />
  );
}
