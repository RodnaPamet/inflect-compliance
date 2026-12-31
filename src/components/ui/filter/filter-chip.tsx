import type { ElementType } from "react";

/** The frame of a filter's pill, in the filter bar and where a filter is only shown. */
export const FILTER_PILL_FRAME =
  "flex min-w-0 max-w-full items-stretch divide-x divide-border-default rounded-lg border border-border-default bg-bg-default text-sm text-content-emphasis";

/**
 * A filter a list is set to, in the look `Filter.List` gives it, to read and
 * not to change: the assistant shows with it what a list it put together is
 * filtered by. Nothing takes the reader further here, so a long value wraps
 * and is never cut.
 */
export function FilterChip({
  icon: Icon,
  label,
  value,
}: {
  icon: ElementType<{ className?: string }>;
  label: string;
  value: string;
}) {
  return (
    <div className={FILTER_PILL_FRAME}>
      {/* The name keeps its words whole and leaves the value room on a phone:
          a custom field may have a long one. */}
      <span className="flex max-w-44 shrink-0 items-center gap-2.5 px-3 py-2">
        <Icon
          className="h-4 w-4 shrink-0 text-content-muted"
          aria-hidden="true"
        />
        <span className="min-w-0 break-words">{label}</span>
      </span>
      <span className="min-w-0 px-3 py-2 wrap-anywhere">{value}</span>
    </div>
  );
}
