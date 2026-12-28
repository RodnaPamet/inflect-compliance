'use client';

/** Which audit the page is about (Infleqt Audit 6b). It is kept in the address, so a link opens the same one. */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { CappedList } from '@/lib/list-backfill-cap';
import { CACHE_KEYS } from '@/lib/swr-keys';

import { wholeChoice } from './dataset-ui';

export interface AuditChoice {
    id: string;
    title: string;
    status: string;
}

/** The audits to choose from and the one chosen: the one the address names, else the newest that is still open. */
export function useAuditChoice(initialAuditId: string | undefined, hrefOf: (auditId: string) => string, openOnly = false) {
    const query = useTenantSWR<CappedList<AuditChoice>>(CACHE_KEYS.audits.list());
    const [chosen, setChosen] = useState(initialAuditId);
    const audits = useMemo(() => (query.data?.rows ?? []).filter(({ status }) => !openOnly || !isAuditReadOnly(status)), [query.data, openOnly]);
    const audit = audits.find(({ id }) => id === chosen) ?? (chosen ? undefined : (audits.find(({ status }) => !isAuditReadOnly(status)) ?? audits[0]));
    return {
        audits: query.data ? audits : undefined,
        /** The one chosen; an audit the address names is asked for although the list does not hold it. */
        auditId: audit?.id ?? chosen,
        audit,
        error: query.error,
        choose: (id: string) => {
            setChosen(id);
            window.history.replaceState(window.history.state, '', hrefOf(id));
        },
    };
}

export function AuditPicker({ audits, auditId, onChoose }: { audits: readonly AuditChoice[] | undefined; auditId: string | undefined; onChoose: (id: string) => void }) {
    const t = useTranslations('auditDatasets');
    const options = useMemo<ComboboxOption[] | undefined>(() => audits?.map(({ id, title }) => ({ value: id, label: title })), [audits]);
    const chosen = options?.find(({ value }) => value === auditId) ?? null;
    return (
        <FormField label={t('list.audit')} className="max-w-xl">
            <Combobox
                id="client-data-audit"
                options={options}
                selected={chosen}
                setSelected={(option) => option && onChoose(option.value)}
                placeholder={t('list.auditPlaceholder')}
                searchPlaceholder={t('list.auditSearch')}
                emptyState={t('list.auditNone')}
                matchTriggerWidth
                forceDropdown
                {...wholeChoice(t('list.audit'), chosen?.label as string | undefined)}
                caret
            />
        </FormField>
    );
}
