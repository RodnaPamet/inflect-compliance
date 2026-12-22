'use client';

/**
 * The builder's "If" (Islestone module A35e; Islestone's
 * `builder/ConditionsFields.tsx`, sub-phase 5.1b, same licensor; its owner
 * decision 619): conditions on the item as it is when the rule runs, in the
 * work-item list's own filter toolbar and grammar, over the builder's own state
 * and never the address. A project's custom fields are not offered, since the
 * page across projects carries none, and "me" is never kept, since an automation
 * is nobody's "me".
 */
import { useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';

import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { useMembers, useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { buildWorkItemFilterDefs } from '@/components/pm/work-items/filter-defs';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { fieldIdOfFilterKey } from '@/lib/pm/work-items/custom-fields';
import { Heading } from '@inflect/ui/components/ui/typography';

const EVERY_PROJECT = {};

/** The conditions the toolbar's state makes: keys with values, no custom field, never "me". */
export function conditionsOfState(state: Readonly<Record<string, readonly string[]>>): Record<string, string[]> {
    const kept = Object.entries(state).flatMap(([key, values]) => (fieldIdOfFilterKey(key) ? [] : [[key, values.filter((v) => v !== 'me')] as const]));
    return Object.fromEntries(kept.filter(([, values]) => values.length > 0));
}

export function ConditionsFields({ initial, onChange }: { initial: Record<string, string[]>; onChange: (conditions: Record<string, string[]>) => void }) {
    const t = useTranslations('modules.pm.automations.builder');
    const tDefs = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const { members } = useMembers();
    const defs = useMemo(() => buildWorkItemFilterDefs(config, members, EVERY_PROJECT, (k, v) => tDefs(k, v)), [config, members, tDefs]);
    const ctx = useFilterContext(defs.filters, defs.filterKeys, { syncUrl: false, initialState: initial });
    return (
        <section aria-labelledby="pm-automation-if" className="space-y-default">
            <Heading level={3} as="h2" id="pm-automation-if">
                {t('if')}
            </Heading>
            <p className="text-xs text-content-muted">{t('conditionsHint')}</p>
            <FilterProvider value={ctx}>
                <ConditionsReporter onChange={onChange} />
                <FilterToolbar filters={defs.filters} />
            </FilterProvider>
        </section>
    );
}

function ConditionsReporter({ onChange }: { onChange: (conditions: Record<string, string[]>) => void }) {
    const { state } = useFilters();
    useEffect(() => {
        onChange(conditionsOfState(state));
    }, [state, onChange]);
    return null;
}
