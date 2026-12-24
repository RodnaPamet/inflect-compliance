/**
 * Filters of the fixed-asset page (Inflect Business P18): the book every view
 * reads, then each view's own: an asset's status and class, the first and last
 * month of the movements, a batch's month and status. All live in the URL and
 * are the API's own filters.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CalendarClock, CircleDot, Layers } from 'lucide-react';
import { ASSET_STATUSES, DEPRECIATION_STATUSES, type AssetView } from '@/lib/erp/assets/register-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const ERP_ASSET_FILTER_KEYS = ['book', 'status', 'class', 'from', 'to', 'period', 'run'] as const;

export interface AssetFilterOptions {
    view: AssetView;
    books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>;
    periods: readonly string[];
    classes: ReadonlyArray<{ id: string; code: string; label: string }>;
}

function labels(t: T, prefix: string, keys: readonly string[]): Record<string, string> {
    return Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));
}

function assetFilterDefsInput(t: T, tGroup: TGroup, { view, books, periods, classes }: AssetFilterOptions) {
    const f = (key: string) => ({ label: t(`erp.assetRegister.filters.${key}`), description: t(`erp.assetRegister.filters.${key}Desc`), group: tGroup('attributes') });
    const one = { multiple: false, resetBehavior: 'clearable' } as const;
    const months = periods.map((p) => ({ value: p, label: p }));
    const own = {
        register: {
            status: { ...f('status'), ...one, icon: CircleDot, options: optionsFromEnum(labels(t, 'erp.assetRegister.status', ASSET_STATUSES)) },
            class: { ...f('class'), ...one, icon: Layers, options: classes.map((c) => ({ value: c.id, label: `${c.code} · ${c.label}` })) },
        },
        movements: {
            from: { ...f('from'), ...one, icon: CalendarClock, options: months },
            to: { ...f('to'), ...one, icon: CalendarClock, options: months },
        },
        depreciation: {
            period: { ...f('period'), ...one, icon: CalendarClock, options: months },
            run: { ...f('run'), ...one, icon: CircleDot, options: optionsFromEnum(labels(t, 'erp.assetRegister.runStatus', DEPRECIATION_STATUSES)) },
        },
        classes: {},
    } as const;
    return {
        book: { ...f('book'), ...one, icon: BookOpen, options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })) },
        ...own[view],
    };
}

export function buildErpAssetFilters(t: T, tGroup: TGroup, options: AssetFilterOptions) {
    return createTypedFilterDefs()(assetFilterDefsInput(t, tGroup, options)).filters;
}
