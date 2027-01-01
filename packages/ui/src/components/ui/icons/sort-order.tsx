import { cn } from "../../../lib/cn";

const FAINT = "opacity-40";

/**
 * How a table column is sorted: a triangle up over a triangle down. The one
 * the column follows is full, and with no sort both are faint, which says
 * that a press would sort. The column's header says the order in words
 * (`aria-sort`), so the drawing is hidden from a screen reader.
 *
 * Nothing moves. The icons barrel is in every route's first load, so an
 * animation engine imported here would be too.
 */
export function SortOrder({
  order,
  className,
}: {
  order: "asc" | "desc" | null;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 10 14"
      fill="currentColor"
      className={cn("w-2.5 text-content-emphasis", className)}
    >
      <path data-order="asc" d="M5 1.5 8.5 6h-7z" className={order === "asc" ? undefined : FAINT} />
      <path data-order="desc" d="M5 12.5 1.5 8h7z" className={order === "desc" ? undefined : FAINT} />
    </svg>
  );
}
