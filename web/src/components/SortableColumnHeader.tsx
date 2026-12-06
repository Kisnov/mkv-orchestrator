import { ArrowUpDown, ChevronDown, ChevronUp } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

export type SortDirection = "asc" | "desc";

export function SortableColumnHeader({ active, direction, label, onSort, className = "", style, children }: {
  active: boolean;
  direction: SortDirection;
  label: ReactNode;
  onSort: () => void;
  className?: string;
  style?: CSSProperties;
  /** Shown after the sort button, such as a resize handle. */
  children?: ReactNode;
}) {
  const Icon = active ? (direction === "asc" ? ChevronUp : ChevronDown) : ArrowUpDown;
  const text = typeof label === "string" ? label : "column";
  return (
    <th className={["border-b border-border px-3 py-2 font-semibold", className].join(" ")} style={style} aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={onSort} className="inline-flex w-full items-center gap-1.5 text-left hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" aria-label={`Sort by ${text}`}>
        <span>{label}</span><Icon size={13} aria-hidden="true" />
      </button>
      {children}
    </th>
  );
}
