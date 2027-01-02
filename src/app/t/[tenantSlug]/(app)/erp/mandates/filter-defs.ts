/** Filters of the register of who may file (Inflect Business P31): company, service and how a mandate stands. All live in the URL. */
import { createTypedFilterDefs, optionsFromEnum } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { BookOpen, CircleDot, FileText } from 'lucide-react';
import { MANDATE_STANDINGS } from '@/lib/erp/mandates-ui';
import { NAP_SERVICES } from '@/lib/erp/setup-ui';

type T = (key: string) => string;

export const ERP_MANDATE_FILTER_KEYS = ['book', 'service', 'standing'] as const;

const labels = (t: T, prefix: string, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, t(`${prefix}.${k}`)]));

export function buildErpMandateFilters(t: T, tGroup: T, books: ReadonlyArray<{ id: string; code: string; entityLabel: string }>) {
    const one = { group: tGroup('attributes'), multiple: false, resetBehavior: 'clearable' } as const;
    return createTypedFilterDefs()({
        book: {
            ...one, label: t('erp.filings.filters.book'), description: t('erp.filings.filters.bookDesc'), icon: BookOpen,
            options: books.map((b) => ({ value: b.id, label: `${b.code} · ${b.entityLabel}` })),
        },
        service: {
            ...one, label: t('erp.mandates.col.service'), description: t('erp.mandates.filters.serviceDesc'), icon: FileText,
            options: optionsFromEnum(labels(t, 'erp.setup.napService', NAP_SERVICES)),
        },
        standing: {
            ...one, label: t('erp.mandates.col.standing'), description: t('erp.mandates.filters.standingDesc'), icon: CircleDot,
            options: optionsFromEnum(labels(t, 'erp.mandates.standing', MANDATE_STANDINGS)),
        },
    }).filters;
}
