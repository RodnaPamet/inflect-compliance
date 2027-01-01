// ─── The time-series chart: data, props and contexts ──────────────────
//
// What a caller hands to `TimeSeriesChart`, and what the chart hands on to
// the axes and shapes drawn inside it. Only types come from visx here, so
// importing this module loads no chart code.

import type { scaleBand, scaleLinear, scaleUtc } from '@visx/scale';
import type { TooltipWithBoundsProps, UseTooltipParams } from '@visx/tooltip';
import type {
  ComponentType,
  MouseEvent,
  ReactElement,
  RefObject,
  TouchEvent,
} from 'react';

/**
 * Values whose shape is not named. A series reads its own values, so
 * `Series<{ open: number }>` fits a `Series` without a type argument only
 * when that default is `any`: `unknown` would refuse every real series.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the reason is above: no narrower default accepts every series
type AnyValues = any;

/** The values measured at one moment, by name. */
export type Datum = Record<string, AnyValues>;

/** One moment on the time axis with everything measured then. */
export interface TimeSeriesDatum<T extends Datum = AnyValues> {
  date: Date;
  values: T;
}

/** What a chart draws: its moments, oldest first. */
export type Data<T extends Datum = AnyValues> = TimeSeriesDatum<T>[];

/** Reads one value out of a datum. */
export type AccessorFn<T extends Datum = AnyValues, V = number> = (
  datum: TimeSeriesDatum<T>,
) => V;

/** One line, area or stack segment. */
export interface Series<T extends Datum = AnyValues, V = number> {
  id: string;
  /** Shapes draw a series only when this is `true`. */
  isActive?: boolean;
  /** Null where the series has no value: an area leaves a gap there, and a bar is not drawn. */
  valueAccessor: AccessorFn<T, V | null>;
  /** A `text-*` token class. The shapes paint with `currentColor`. */
  colorClassName?: string;
}

export interface ChartProps<T extends Datum = AnyValues> {
  data: Data<T>;
  series: Series<T>[];
  /** `area` runs along a continuous time scale, `bar` gives each datum a band. */
  type?: 'area' | 'bar';
  tooltipContent?: (datum: TimeSeriesDatum<T>) => ReactElement | string;
  tooltipClassName?: string;
  /** The datum whose tooltip is open while nobody points at the chart. */
  defaultTooltipIndex?: number | null;
  /** The date a pointer picked in this chart, `null` once it has left. */
  onHoverDateChange?: (date: Date | null) => void;
  /** Pixels around the plot. */
  margin?: ChartMargin;
  /** Room above and below the values, as shares of their range. */
  padding?: ChartPadding;
}

export type ChartXScale =
  | ReturnType<typeof scaleUtc<number>>
  | ReturnType<typeof scaleBand<Date>>;

export type ChartYScale = ReturnType<typeof scaleLinear<number>>;

/** What the axes and shapes inside a chart read: every prop settled, and the scales. */
export interface ChartContext<T extends Datum = AnyValues>
  extends Required<Omit<ChartProps<T>, 'onHoverDateChange'>>,
    Pick<ChartProps<T>, 'onHoverDateChange'> {
  /** Size of the plot, without the margins. */
  width: number;
  height: number;
  startDate: Date;
  endDate: Date;
  /** A UTC scale in an `area` chart, a band scale in a `bar` chart. */
  xScale: ChartXScale;
  yScale: ChartYScale;
  minY: number;
  maxY: number;
  /** What the y axis has asked for on top of the left margin, if anything yet. */
  leftAxisMargin?: number;
  setLeftAxisMargin: (pixels: number) => void;
}

/** The hover of a chart. `tooltipData` is the datum it stands on. */
export interface ChartTooltipContext<T extends Datum = AnyValues>
  extends UseTooltipParams<TimeSeriesDatum<T>> {
  handleTooltip: (event: MouseEvent<Element> | TouchEvent<Element>) => void;
  TooltipWrapper: ComponentType<TooltipWithBoundsProps>;
  /** For the layer that the tooltip is placed in. */
  containerRef: RefObject<HTMLDivElement | null>;
}

// ─── Epic 59 — shared chart contracts ─────────────────────────────────
//
// The types above are the visx-tied surface the `TimeSeriesChart`
// primitive consumes directly. The contracts below are the
// consumer-facing shapes every chart surface in the app should speak
// — sparklines, bar charts, progress widgets, KPI cards, and any
// future reporting component. They carry zero domain semantics
// (the host product's nouns stay out of `charts/`) and no
// visx dependency, so non-chart consumers (tooltip content, export
// serialisers, API clients) can import them without pulling a d3
// transitive.

// ─── Primitive point shapes ──────────────────────────────────────────

/**
 * A single time-series measurement. The flat `{ date, value }` shape
 * the sparkline, mini-chart, and any other "one line, one metric"
 * surface consumes. For charts that need multiple metrics per
 * timestamp, see {@link TimeSeriesDatum} above.
 */
export interface TimeSeriesPoint<V = number> {
  date: Date;
  value: V;
}

/**
 * A single categorical measurement — `{ label, value }`. Used by
 * grouped bar charts, ranked-list views, and any chart where the
 * x-axis is discrete rather than temporal.
 */
export interface CategoryPoint<V = number> {
  label: string;
  value: V;
}

/**
 * Alias for the `{ date, value }[]` shape sparkline / mini-chart
 * components accept. Using the alias keeps the component prop types
 * consistent and self-documenting.
 */
export type SparklineData<V = number> = ReadonlyArray<TimeSeriesPoint<V>>;

// ─── Chart dimensions ────────────────────────────────────────────────

/**
 * Absolute pixel values for margins around the chart area.
 * Separated from the chart props so layout helpers and axis
 * components can trade in it directly.
 */
export interface ChartMargin {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Decimal percentages for padding above and below the highest and
 * lowest y-values. Keeps plotted series from clipping the chart
 * edges at their extremes.
 */
export interface ChartPadding {
  top: number;
  bottom: number;
}

/**
 * Rendered chart dimensions. `width` + `height` are always present
 * (usually provided by `<ParentSize>`); `margin` and `padding` are
 * optional — consumers that don't supply them inherit the primitive's
 * defaults.
 */
export interface ChartDimensions {
  width: number;
  height: number;
  margin?: ChartMargin;
  padding?: ChartPadding;
}

// ─── Series (display-oriented) ───────────────────────────────────────

/**
 * A display-oriented variant of {@link Series}. Adds a required
 * `label` (used in legends, tooltips, and accessibility copy).
 * Extend this for chart surfaces that render their own legend.
 */
export interface LabeledSeries<T extends Datum = Datum, V = number>
  extends Series<T, V> {
  label: string;
}

// ─── Tooltip payload ─────────────────────────────────────────────────

/**
 * Structured payload every `tooltipContent` render function receives.
 * Generic over the datum shape so consumers get autocomplete on
 * `payload.datum.values.<field>` without a cast.
 *
 * Not tied to visx — a future tooltip surface (modal, docked panel,
 * URL-synced detail drawer) can consume the same payload shape.
 */
export interface TooltipPayload<T extends Datum = Datum> {
  /** The datum under the cursor. */
  datum: TimeSeriesDatum<T>;
  /** The date value under the cursor. `null` once the hover clears. */
  date: Date | null;
  /** Index of the datum within the chart's source data array. */
  index: number;
}

// ─── Progress metrics ────────────────────────────────────────────────

/**
 * A single progress measurement the `ProgressCard` / dashboard KPI
 * widgets render. `current` + `target` are the two values the bar
 * fills from; `unit` is the optional trailing display unit (e.g.
 * "%", "items", "days"). When `target` is omitted, consumers
 * default to 100 — the common percent-coverage case.
 */
export interface ProgressMetric {
  /** Current measured value. */
  current: number;
  /** Target / maximum. Defaults to 100 in consumers (percent scale). */
  target?: number;
  /** Display unit suffix. */
  unit?: string;
  /** Optional label for accessibility / legend. */
  label?: string;
}

/**
 * A single segment on a stacked progress visualisation. `id` is
 * stable (React keying); `label` is human-readable;
 * `colorClassName` is a Tailwind token class rather than a hex code
 * so the segment inherits theme changes.
 */
export interface ProgressSegment {
  id: string;
  label: string;
  value: number;
  colorClassName?: string;
}

// ─── KPI card data ───────────────────────────────────────────────────

/**
 * The primitive a single KPI card renders. Kept small on purpose —
 * anything more elaborate (sparkline, segmented breakdown) is a
 * separate prop on the component, not a field on the metric itself.
 */
export interface KpiMetric {
  label: string;
  /** `null` / `undefined` ⇒ "no data"; consumers render a fallback. */
  value: number | null | undefined;
  format?: 'number' | 'percent' | 'compact';
  /** Delta vs. the previous period. `null` / `undefined` hides the indicator. */
  delta?: number | null;
  /** Human-readable label for the delta — "vs. last quarter", etc. */
  deltaLabel?: string;
  /** Free-form secondary line (e.g. "15 of 20 done"). */
  subtitle?: string;
}

// ─── Chart lifecycle state ───────────────────────────────────────────

/**
 * Discriminated union for the "what is the chart showing" question.
 * Consumers that wrap a chart with its own data-fetching hook (the
 * dashboard / reporting surfaces do this) should store their fetch
 * result as a `ChartState<T>` and render the appropriate branch —
 * avoiding the `loading ? … : error ? … : data?.length ? … : emptyState`
 * nested-ternary drift that pre-Epic-59 chart call sites all had.
 */
export type ChartState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'error'; readonly message?: string }
  | { readonly kind: 'ready'; readonly data: T };

/** Constructor helper: `chartLoading()`. */
export function chartLoading<T>(): ChartState<T> {
  return { kind: 'loading' };
}
/** Constructor helper: `chartEmpty()`. */
export function chartEmpty<T>(): ChartState<T> {
  return { kind: 'empty' };
}
/** Constructor helper: `chartError('reason')`. */
export function chartError<T>(message?: string): ChartState<T> {
  return { kind: 'error', message };
}
/** Constructor helper: `chartReady(data)`. */
export function chartReady<T>(data: T): ChartState<T> {
  return { kind: 'ready', data };
}
/** Narrowing helper: `isChartReady(state) ? state.data : fallback`. */
export function isChartReady<T>(
  state: ChartState<T>,
): state is { readonly kind: 'ready'; readonly data: T } {
  return state.kind === 'ready';
}
