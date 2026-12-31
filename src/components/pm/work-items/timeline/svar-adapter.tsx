'use client';

/**
 * The ONE file that imports the timeline widget (Islestone module A15;
 * Islestone's `svar-adapter.tsx`, same licensor; its ADR 0010 §7 and owner
 * decision 182): SVAR's widget (`@svar-ui/react-gantt` 2.8.6), MIT core only.
 * It maps the view model's rows to the widget and keeps every editing path
 * shut. `tests/guards/pm-svar-core-only.test.ts` holds this file to that: the
 * React package is imported here alone and its two stylesheets in
 * `timeline.css` alone, the theme is given `fonts={false}`, and the widget is
 * given only the props named in its allowlist (no PRO option).
 *
 *   - **No third-party request.** `fonts={false}` keeps the theme from
 *     loading `cdn.svar.dev`'s icon font; the CSS is the two packages' plain
 *     stylesheets (`all.css` and `@svar-ui/react-core`'s stylesheet carry
 *     `@font-face` rules naming that CDN), which `timeline.css` imports into
 *     its own layer; it maps the widget's variables to the product's tokens
 *     and draws its few icons.
 *   - **The widget never writes** (decision 194). Every action that would
 *     change a task or a link is refused in `init` with
 *     `api.intercept(…, () => false)`; no toolbar, editor or context menu is
 *     rendered. For a reader who edits work items (`editable`) the widget is
 *     not `readonly`, so a bar can be dragged and a link drawn, but only the
 *     module acts on it: a dropped bar's `update-task` is read
 *     (`dropFromWidget`), refused, and handed to `onDateDrop`, which opens
 *     "Change dates"; the bars are then drawn again from the cached rows (the
 *     drag had moved the bar's pixels). A drawn end-to-start link's
 *     `add-link` goes to `onLinkDraw` ("WEB-1 blocks WEB-2?"); any other link
 *     type is refused (`onLinkRefused`); a link's delete button goes to
 *     `onLinkRemove` (the undo toast). A bar outside `draggableIds` (done,
 *     archived, a summary, a context row, a diamond) cannot be dragged
 *     (`drag-task` refused), and a link to or from one outside `linkableIds`
 *     is refused. Every relation and date still goes through the API.
 *   - **The module's own critical path** (decision 198): the bar's content is
 *     `taskTemplate`'s element carrying `data-critical`, `data-late`,
 *     `data-conflict` and `data-context`. The widget gives a link no template
 *     and sets its own `wx-critical` only in PRO, so the adapter marks the
 *     link's element `data-critical` (`useCriticalLinks`) and `timeline.css`
 *     colours it. Islestone writes one CSS rule per relation in a `<style>`
 *     element, which `tests/guards/csp-style-guardrails.test.ts` refuses here.
 *   - **Today and non-working days** are cell classes from `highlightTime`
 *     (the widget's markers are PRO).
 *   - **What a screen reader is told of the rows** is mended in the widget's
 *     grid by `patches/@svar-ui+react-grid+2.7.10.patch`: it numbered rows from
 *     0 and only among those drawn, and called a list with expandable rows a
 *     plain `grid`. Only a row with rows under it is `open`.
 *
 * **Two row models, one widget** (A16e, Islestone's decision 216): the item
 * timeline's (`timeline-model.ts`) and the roadmap's (`roadmap-model.ts`:
 * goals, initiatives and projects as bars, due dates as diamonds). The roadmap
 * never edits (`editable` stays false, so the widget is `readonly` and every
 * changing action is still refused); it supplies its own grid columns
 * (`gridColumns`) and opens a record's timeline from `onSelect`.
 *
 * Loaded with `next/dynamic` (`ssr: false`) from `TimelineChart`, so the
 * widget's code ships only on a timeline or a roadmap.
 */
import './timeline.css';

import { Gantt as TimelineWidget, Willow } from '@svar-ui/react-gantt';
import type { IApi, ITask } from '@svar-ui/react-gantt';
import { useCallback, useEffect, useMemo, useRef, useState, type FC, type RefObject } from 'react';

import { useTheme } from '@/components/theme/ThemeProvider';
import { formatDateCompact, formatMonthShort, formatMonthYear } from '@inflect/ui/lib/format-date';

import { addOneDay, cellContainsDay, dropFromWidget, epochDayOfLocal, localDate, toWidgetTask, type ChartLink, type ChartTask, type TimelineZoom, type WidgetDrop } from './timeline-model';

/** Every action that would change a task or a link and that the module never takes from the widget. */
export const REFUSED_ACTIONS = ['add-task', 'delete-task', 'copy-task', 'move-task', 'indent-task', 'split-task', 'update-link', 'show-editor', 'schedule-tasks', 'undo', 'redo'] as const;

/**
 * The actions the module reads and then refuses: a drop (`update-task`),
 * a drag in progress (`drag-task`, refused for a bar that may not move), a
 * drawn link (`add-link`) and a link's removal (`delete-link`). The widget
 * applies none of them itself.
 */
export const READ_THEN_REFUSED_ACTIONS = ['update-task', 'drag-task', 'add-link', 'delete-link'] as const;

export interface TimelineAdapterProps {
    tasks: readonly ChartTask[];
    links: readonly ChartLink[];
    criticalLinkIds: readonly string[];
    range: { start: string; end: string };
    zoom: TimelineZoom;
    /** Today, `YYYY-MM-DD`. */
    asOf: string;
    /** Days non-working on every calendar in view (epoch days). */
    nonWorking: ReadonlySet<number>;
    /** A cycle's days, shaded (`YYYY-MM-DD`, inclusive). */
    highlightRange?: { start: string; end: string };
    /** Column headers, the float cell's words and a quarter's name, translated by the caller. */
    labels: { key: string; title: string; float: string; contextGroup: string; quarter: (quarter: number) => string };
    floatLabel: (task: ChartTask) => string;
    /** A bar or row of an item was chosen. */
    onOpen: (id: string) => void;
    /** The reader edits work items: bars can be dragged and links drawn; otherwise the widget is `readonly`. */
    editable?: boolean;
    /** The items whose bars may be dragged (`editableRows().dates`). */
    draggableIds?: ReadonlySet<string>;
    /** The items a link may be drawn to or from (`editableRows().dependencies`). */
    linkableIds?: ReadonlySet<string>;
    /** A bar was dropped: open "Change dates" with what it asks. */
    onDateDrop?: (id: string, drop: WidgetDrop) => void;
    /** An end-to-start link was drawn: "WEB-1 blocks WEB-2?". */
    onLinkDraw?: (sourceId: string, targetId: string) => void;
    /** A link of another type was drawn, or between items it may not join. */
    onLinkRefused?: () => void;
    /** A link's delete button: remove the relation behind the undo toast. */
    onLinkRemove?: (linkId: string) => void;
    /**
     * The grid's columns beside the widget's own title column (the roadmap's
     * progress and health); omitted, the timeline's key and float.
     */
    gridColumns?: ReadonlyArray<GridColumn>;
    /** Any row was chosen, whatever its id (the roadmap opens a record's timeline, decision 217). */
    onSelect?: (id: string) => void;
}

/** One grid column the caller fills from its own rows, after the widget's title column. */
export interface GridColumn {
    id: string;
    header: string;
    width: number;
    cell: (task: ChartTask) => string;
}

/** A chart cell (a local midnight) as the UTC day the date helpers print. */
const utcDay = (d: Date) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));

interface ZoomScale {
    cellWidth: number;
    scales: Array<{ unit: string; step: number; format: (d: Date) => string }>;
}

function zoomScale(zoom: TimelineZoom, quarter: (n: number) => string): ZoomScale {
    const year = { unit: 'year', step: 1, format: (d: Date) => String(d.getFullYear()) };
    const month = { unit: 'month', step: 1, format: (d: Date) => formatMonthYear(utcDay(d)) };
    switch (zoom) {
        case 'day':
            return { cellWidth: 34, scales: [month, { unit: 'day', step: 1, format: (d) => String(d.getDate()) }] };
        case 'week':
            return { cellWidth: 60, scales: [month, { unit: 'week', step: 1, format: (d) => formatDateCompact(utcDay(d)) }] };
        case 'month':
            return { cellWidth: 110, scales: [year, { unit: 'month', step: 1, format: (d) => formatMonthShort(utcDay(d)) }] };
        case 'quarter':
            return { cellWidth: 140, scales: [year, { unit: 'quarter', step: 1, format: (d) => quarter(Math.floor(d.getMonth() / 3) + 1) }] };
    }
}

/** The bar's content: a full-size element the stylesheet colours by its data attributes. */
const BarContent: FC<{ data: ITask }> = ({ data }) => (
    <div
        className="pm-timeline-bar"
        data-critical={data.pmCritical ? 'true' : undefined}
        data-late={data.pmLate ? 'true' : undefined}
        data-conflict={data.pmConflict ? 'true' : undefined}
        data-context={data.pmContext ? 'true' : undefined}
        data-done={data.pmDone ? 'true' : undefined}
        data-kind={String(data.pmKind ?? '')}
        data-draggable={data.pmDraggable ? 'true' : undefined}
        data-linkable={data.pmLinkable ? 'true' : undefined}
    >
        {data.type === 'milestone' ? null : <span className="pm-timeline-bar-text">{String(data.text ?? '')}</span>}
    </div>
);

/**
 * Marks the critical links' elements `data-critical`, again whenever the
 * widget draws links anew (it names each by its relation, `:<id>`).
 */
function useCriticalLinks(host: RefObject<HTMLElement | null>, ids: readonly string[]): void {
    useEffect(() => {
        const root = host.current;
        if (!root) return undefined;
        const critical = new Set(ids.map((id) => `:${id}`));
        const mark = () => {
            for (const link of root.querySelectorAll('[data-link-id]')) link.toggleAttribute('data-critical', critical.has(link.getAttribute('data-link-id') ?? ''));
        };
        mark();
        const drawn = new MutationObserver(mark);
        drawn.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-link-id'] });
        return () => drawn.disconnect();
    }, [host, ids]);
}

export default function SvarTimelineAdapter(props: TimelineAdapterProps) {
    const { tasks, links, criticalLinkIds, range, zoom, asOf, nonWorking, highlightRange, labels, floatLabel, editable = false } = props;
    // A refused drop leaves the bar where the drag put it: a new array draws every bar again from the cached rows.
    const [redraw, setRedraw] = useState(0);
    const widgetTasks = useMemo(() => {
        void redraw; // only asks for a fresh array
        const parents = new Set(tasks.map((t) => t.parent));
        return tasks.map((t) => ({
            ...toWidgetTask(t, floatLabel(t), labels.contextGroup, parents.has(t.id)),
            pmDraggable: editable && Boolean(props.draggableIds?.has(t.id)),
            pmLinkable: editable && Boolean(props.linkableIds?.has(t.id)),
            pmCells: Object.fromEntries((props.gridColumns ?? []).map((c) => [c.id, c.cell(t)])),
        }));
    }, [tasks, floatLabel, labels.contextGroup, redraw, editable, props.draggableIds, props.linkableIds, props.gridColumns]);
    const widgetLinks = useMemo(() => links.map((l) => ({ id: l.id, source: l.source, target: l.target, type: 'e2s' as const, lag: 0 })), [links]);
    const asOfDay = useMemo(() => epochDayOfLocal(localDate(asOf)), [asOf]);
    const { cellWidth, scales } = useMemo(() => zoomScale(zoom, labels.quarter), [zoom, labels.quarter]);
    // The widget reads its grid colour from the theme once, when it mounts: a theme change remounts it.
    const { theme } = useTheme();

    const highlightTime = useCallback(
        (date: Date, unit: string) => {
            const classes: string[] = [];
            if (cellContainsDay(date, unit, asOfDay)) classes.push('pm-timeline-today');
            if (unit === 'day' && nonWorking.has(epochDayOfLocal(date))) classes.push('pm-timeline-nonworking');
            if (highlightRange && unit === 'day') {
                const day = epochDayOfLocal(date);
                if (day >= epochDayOfLocal(localDate(highlightRange.start)) && day <= epochDayOfLocal(localDate(highlightRange.end))) classes.push('pm-timeline-cycle');
            }
            return classes.join(' ');
        },
        [asOfDay, nonWorking, highlightRange],
    );

    const { gridColumns } = props;
    const columns = useMemo(() => {
        const title = { id: 'text', header: labels.title, width: 170, flexgrow: 1 };
        if (gridColumns) {
            const cells = gridColumns.map((c) => ({
                id: `pm-${c.id}`,
                header: c.header,
                width: c.width,
                template: (_v: unknown, row: ITask) => String((row.pmCells as Record<string, string> | undefined)?.[c.id] ?? ''),
            }));
            return [title, ...cells];
        }
        return [
            { id: 'pmKey', header: labels.key, width: 80, template: (_v: unknown, row: ITask) => String(row.pmKey ?? '') },
            title,
            { id: 'pmFloat', header: labels.float, width: 130, align: 'center' as const, template: (_v: unknown, row: ITask) => String(row.pmFloat ?? '') },
        ];
    }, [labels.key, labels.title, labels.float, gridColumns]);

    // Below md there is no room for both: the widget then shows the task list
    // alone, and its switch to the bars is an icon of the font that is not
    // loaded. The bars carry the titles, and the list is the Table beside "Chart".
    const [chartOnly] = useState(() => !window.matchMedia('(min-width: 768px)').matches);

    const host = useRef<HTMLDivElement>(null);
    useCriticalLinks(host, criticalLinkIds);

    // The widget calls `init` once: its handlers read the latest props through a ref.
    const latest = useRef(props);
    useEffect(() => {
        latest.current = props;
    });
    const init = useCallback((api: IApi) => {
        for (const action of REFUSED_ACTIONS) api.intercept(action, () => false);
        api.intercept('drag-task', (ev: { id?: unknown }) => {
            const p = latest.current;
            return Boolean(p.editable && typeof ev?.id === 'string' && p.draggableIds?.has(ev.id));
        });
        api.intercept('update-task', (ev: { id?: unknown; diff?: unknown; task?: unknown }) => {
            const p = latest.current;
            const id = typeof ev?.id === 'string' ? ev.id : null;
            const drop = dropFromWidget(ev);
            if (p.editable && id && drop && p.draggableIds?.has(id)) p.onDateDrop?.(id, drop);
            setRedraw((n) => n + 1);
            return false;
        });
        api.intercept('add-link', (ev: { link?: { source?: unknown; target?: unknown; type?: unknown } }) => {
            const p = latest.current;
            const { source, target, type } = ev?.link ?? {};
            const joinable = typeof source === 'string' && typeof target === 'string' && source !== target && p.linkableIds?.has(source) && p.linkableIds?.has(target);
            if (p.editable && joinable && type === 'e2s') p.onLinkDraw?.(source as string, target as string);
            else if (p.editable) p.onLinkRefused?.();
            return false;
        });
        api.intercept('delete-link', (ev: { id?: unknown }) => {
            const p = latest.current;
            if (p.editable && typeof ev?.id === 'string') p.onLinkRemove?.(ev.id);
            return false;
        });
        api.on('select-task', (ev: { id?: unknown }) => {
            const id = typeof ev?.id === 'string' ? ev.id : null;
            if (id && !id.includes(':') && id !== 'context-group') latest.current.onOpen(id);
            if (id) latest.current.onSelect?.(id);
        });
    }, []);

    return (
        <div ref={host} className="pm-timeline" data-editable={editable ? 'true' : undefined}>
            <Willow key={theme} fonts={false}>
                <TimelineWidget
                    tasks={widgetTasks}
                    links={widgetLinks}
                    scales={scales}
                    start={localDate(range.start)}
                    end={addOneDay(localDate(range.end))}
                    cellWidth={cellWidth}
                    cellHeight={34}
                    scaleHeight={30}
                    lengthUnit="day"
                    durationUnit="day"
                    inclusiveEnd
                    autoScale={false}
                    zoom={false}
                    readonly={!editable}
                    columns={columns}
                    gridWidth={380}
                    displayMode={chartOnly ? 'chart' : 'all'}
                    highlightTime={highlightTime}
                    taskTemplate={BarContent}
                    init={init}
                />
            </Willow>
        </div>
    );
}
