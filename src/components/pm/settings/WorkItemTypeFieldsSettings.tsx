'use client';

/**
 * The PM module's settings → a work item type's fields (Islestone module
 * A10b; Islestone's `WorkItemTypeFieldsSettings.tsx`, same licensor, its owner
 * decisions 108 to 112), with the way to the type's review steps: every
 * built-in field the field set configures, with Required, Optional or Hidden
 * (the answer: Shown or Hidden). The rules belong to the type across the
 * workspace; a project's custom fields are ruled in its field manager. The
 * server lists the requirements each field may take, and its refusal is shown
 * as it words it; the change is offered only with `manageWorkConfig`, the
 * predicate the usecase asserts.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Combobox } from '@/components/ui/combobox';
import { useToast } from '@/components/ui/hooks';
import { createColumns } from '@/components/ui/table';
import { TextLink } from '@/components/ui/text-link';
import type { FieldRequirementValue } from '@/lib/pm/work-items/field-sets';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { PM_SETTINGS_PAGES, refusalText, SETTINGS_PATHS, type PmSettingsAffordances, type SettingsTypeFields, useSettingsApi, useTypeFields, useWorkItemTypes } from './settings-data';

type FieldRow = SettingsTypeFields['fields'][number];

export function WorkItemTypeFieldsSettings({ typeId, affordances, back }: { typeId: string; affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const tField = useTranslations('modules.pm.workItems.fieldSet');
    const toast = useToast();
    const tenantHref = useTenantHref();
    const { data: types } = useWorkItemTypes();
    const { data, error, isLoading } = useTypeFields(typeId);
    const { send, setPath } = useSettingsApi();
    const canManage = affordances.manageWorkConfig;
    const typeName = types?.find((ty) => ty.id === typeId)?.name ?? '';
    const notFound = !!error && (error as { status?: number }).status === 404;

    const columns = useMemo(() => {
        const label = (row: FieldRow, r: FieldRequirementValue) => (row.field === 'answer' && r !== 'REQUIRED' ? tField(`answerRequirement.${r}`) : tField(`requirement.${r}`));
        const change = async (row: FieldRow, requirement: FieldRequirementValue) => {
            if (requirement === row.requirement) return;
            try {
                const next = await send<SettingsTypeFields>('PUT', SETTINGS_PATHS.typeFields(typeId), { field: row.field, requirement });
                await setPath<SettingsTypeFields>(SETTINGS_PATHS.typeFields(typeId), () => next);
                toast.success(tField('saved'));
            } catch (err) {
                toast.error(refusalText(err, t('common.failed')));
            }
        };
        return createColumns<FieldRow>([
            { id: 'field', header: t('typeFields.col.field'), cell: ({ row }) => <span className="text-content-emphasis">{tField(`field.${row.original.field}`)}</span> },
            {
                id: 'requirement',
                header: t('typeFields.col.requirement'),
                cell: ({ row }) => {
                    const r = row.original;
                    if (!canManage) return label(r, r.requirement);
                    const options = r.allowed.map((a) => ({ value: a, label: label(r, a) }));
                    return (
                        <Combobox
                            id={`pm-type-field-${r.field}`}
                            selected={options.find((o) => o.value === r.requirement) ?? null}
                            setSelected={(o) => o && void change(r, o.value as FieldRequirementValue)}
                            options={options}
                            caret
                            hideSearch
                            buttonProps={{ 'aria-label': tField('ruleFor', { field: tField(`field.${r.field}`), type: typeName }) }}
                        />
                    );
                },
            },
        ]);
    }, [t, tField, canManage, send, setPath, toast, typeId, typeName]);

    return (
        <EntityListPage<FieldRow>
            header={{ title: t('typeFields.title', { type: typeName }), description: t('typeFields.description'), back }}
            banner={
                <TextLink id="pm-type-review-steps-link" href={tenantHref(PM_SETTINGS_PAGES.typeReviewSteps(typeId))} tone="underline" className="text-sm">
                    {t('typeFields.reviewSteps')}
                </TextLink>
            }
            table={{
                data: data?.fields ?? [],
                columns,
                loading: isLoading,
                error: error && !notFound ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.field,
                selectionEnabled: false,
                emptyState: notFound ? t('typeFields.notFound') : t('typeFields.empty'),
                resourceName: (plural: boolean) => (plural ? t('typeFields.resourcePlural') : t('typeFields.resource')),
                'data-testid': 'pm-settings-type-fields-table',
            }}
        />
    );
}
