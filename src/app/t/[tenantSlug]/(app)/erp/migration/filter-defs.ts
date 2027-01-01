/**
 * Filters of the page of records from the former system (Inflect Business
 * P27.1): the book, then where a set stands. Both live in the URL. A book has
 * few sets, so the second narrows what the API returned at once.
 */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot } from 'lucide-react';
import { MIGRATION_PACK_STATUSES } from '@/lib/erp/cutover/migration-ui';

type T = (key: string) => string;

export const ERP_MIGRATION_FILTER_KEYS = ['book', 'status'] as const;

export function buildErpMigrationFilters(t: T, tGroup: T, books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>) {
    return createTypedFilterDefs()({
        book: {
            label: t('erp.migration.filters.book'),
            description: t('erp.migration.filters.bookDesc'),
            group: tGroup('attributes'),
            icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
            multiple: false,
            resetBehavior: 'clearable',
        },
        status: {
            label: t('erp.migration.filters.status'),
            description: t('erp.migration.filters.statusDesc'),
            group: tGroup('attributes'),
            icon: CircleDot,
            options: optionsFromEnum(Object.fromEntries(MIGRATION_PACK_STATUSES.map((s) => [s, t(`erp.migration.packStatus.${s}`)]))),
            multiple: false,
            resetBehavior: 'clearable',
        },
    }).filters;
}
