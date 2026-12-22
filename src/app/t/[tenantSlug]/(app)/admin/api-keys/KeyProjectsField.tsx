'use client';

/**
 * The projects a key with an Islestone scope is limited to (Islestone module
 * A37a; Islestone's `ApiKeysSettings.tsx`, its projects field, same licensor;
 * its owner decision 648). Shown only while such a scope is ticked. Nothing
 * chosen is every project the person making the key sees.
 *
 * The projects are read from the module's own list, so a person is offered
 * exactly the ones the server lets them name.
 */
import { useTranslations } from 'next-intl';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { PM_API_KEY_PROJECTS_MAX } from '@/lib/modules/pm/contract/api-keys';

export interface KeyProject {
    id: string;
    name: string;
    keyPrefix: string;
}

export function KeyProjectsField({ selected, onChange }: { selected: string[]; onChange: (projectIds: string[]) => void }) {
    const t = useTranslations('admin');
    const { data, error } = useTenantSWR<KeyProject[]>('/pm/projects');
    const options: ComboboxOption[] = (data ?? []).map((p) => ({ value: p.id, label: `${p.keyPrefix} · ${p.name}` }));
    const chosen = new Set(selected);

    return (
        <FormField
            label={t('apiKeys.projectsLabel')}
            hint={t('apiKeys.projectsTooltip')}
            error={selected.length > PM_API_KEY_PROJECTS_MAX ? t('apiKeys.projectsTooMany', { max: PM_API_KEY_PROJECTS_MAX }) : undefined}
        >
            {error ? (
                // Not an empty list: which projects there are is unknown.
                <p className="text-xs text-content-muted" id="key-projects-load-failed">
                    {t('apiKeys.projectsLoadFailed')}
                </p>
            ) : (
                <Combobox
                    multiple
                    id="key-projects-select"
                    selected={options.filter((o) => chosen.has(o.value))}
                    setSelected={(next) => onChange(next.map((o) => o.value))}
                    options={options}
                    placeholder={t('apiKeys.projectsPlaceholder')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full sm:w-72' }}
                />
            )}
        </FormField>
    );
}
