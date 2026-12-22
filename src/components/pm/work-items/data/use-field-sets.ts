'use client';

/**
 * Field sets in the PM views (Islestone module A10b; Islestone's
 * `use-field-sets.ts`, same licensor): the rules come from the server (the
 * view configuration carries every type's built-in rules; a project's
 * custom-field rules are `GET /pm/projects/:id/type-fields`) and are evaluated
 * with `src/lib/pm/work-items/field-sets.ts`, the functions the usecases use.
 * A component asks these hooks, never restates a rule.
 *
 * `useRefusalText` words a write's refusal for the person. A field-set
 * refusal names its fields by key, so it is worded here in the reader's
 * language, its built-in fields included; any other keeps the server's
 * sentence.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { isBuiltInField, resolveFieldSet, type FieldRequirementValue, type FieldSetEntry, type ResolvedFieldSet } from '@/lib/pm/work-items/field-sets';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { useWorkConfig } from './use-work-config';

const typeFieldsPath = (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/type-fields`;

/**
 * A project's custom-field rules for every type, and the write that sets one
 * (`pm_projects.edit`), followed by a fresh read. Without a project nothing
 * is read.
 */
export function useProjectFieldSet(projectId: string | undefined) {
    const { data, mutate } = useTenantSWR<FieldSetEntry[]>(projectId ? typeFieldsPath(projectId) : null);
    const apiUrl = useTenantApiUrl();
    const setRule = useCallback(
        async (typeId: string, customFieldId: string, requirement: FieldRequirementValue) => {
            if (!projectId) return;
            const next = await pmSend<FieldSetEntry[]>('PUT', apiUrl(typeFieldsPath(projectId)), { typeId, customFieldId, requirement });
            await mutate(next, { revalidate: false });
        },
        [apiUrl, mutate, projectId],
    );
    return { rules: data ?? NO_RULES, setRule };
}

const NO_RULES: FieldSetEntry[] = [];

/**
 * The field set of `typeId` in `projectId`: the configuration's built-in
 * rules and the project's custom-field rules for its live fields.
 */
export function useFieldSet(typeId: string | undefined, projectId: string | undefined, liveCustomFieldIds: readonly string[]): ResolvedFieldSet {
    const { fieldSetEntries, estimateUnitOfProject } = useWorkConfig();
    const { rules } = useProjectFieldSet(projectId);
    // The project's team's estimate unit (A19b): a team that does not estimate hides the estimate.
    const estimateUnit = estimateUnitOfProject(projectId);
    const key = liveCustomFieldIds.join(',');
    return useMemo(
        () =>
            resolveFieldSet([...fieldSetEntries.filter((r) => r.projectId === null), ...rules], typeId ?? '', {
                projectId: projectId ?? null,
                liveCustomFieldIds: key ? key.split(',') : [],
                ...(estimateUnit !== undefined ? { estimateUnit } : {}),
            }),
        [fieldSetEntries, rules, typeId, projectId, key, estimateUnit],
    );
}

/**
 * Which of an item's two dates its type hides, for the timeline (A15) and the
 * calendar (A17): a built-in rule is the type's across the workspace.
 */
export function useHiddenDates(): (row: { typeId: string }) => { startDate: boolean; dueDate: boolean } {
    const { fieldSetEntries, types } = useWorkConfig();
    return useMemo(() => {
        const of = (typeId: string) => {
            const { builtIn } = resolveFieldSet(fieldSetEntries, typeId);
            return { startDate: builtIn.startDate === 'HIDDEN', dueDate: builtIn.dueDate === 'HIDDEN' };
        };
        const byType = new Map(types.map((t) => [t.id, of(t.id)] as const));
        return (row) => byType.get(row.typeId) ?? of(row.typeId);
    }, [fieldSetEntries, types]);
}

interface FieldSetRefusal {
    reason: 'FIELD_SET_UNMET' | 'FIELD_HIDDEN';
    fields: string[];
    fieldNames: string[];
    item?: string;
    newType?: boolean;
}

/** The details of a field-set refusal, when `err` is one. */
function fieldSetRefusalOf(err: unknown): FieldSetRefusal | null {
    if (!(err instanceof ApiClientError)) return null;
    const d = err.details as Partial<FieldSetRefusal> | undefined;
    if (!d || (d.reason !== 'FIELD_SET_UNMET' && d.reason !== 'FIELD_HIDDEN') || !Array.isArray(d.fields) || !Array.isArray(d.fieldNames)) return null;
    return d as FieldSetRefusal;
}

/** A write's refusal as the person reads it, or `fallback` when the server gave no sentence. */
export function useRefusalText(): (err: unknown, fallback: string) => string {
    const t = useTranslations('modules.pm.workItems.fieldSet');
    return useCallback(
        (err, fallback) => {
            const refusal = fieldSetRefusalOf(err);
            if (!refusal) return err instanceof ApiClientError && err.reason ? err.reason : fallback;
            const fields = refusal.fields.map((k, i) => (isBuiltInField(k) ? t(`field.${k}`) : (refusal.fieldNames[i] ?? k))).join(', ');
            if (refusal.reason === 'FIELD_HIDDEN') return refusal.item ? t('refused.hiddenItem', { item: refusal.item, fields }) : t('refused.hidden', { fields });
            if (refusal.item) return t('refused.unmetItem', { item: refusal.item, fields });
            return refusal.newType ? t('refused.unmetNewType', { fields }) : t('refused.unmet', { fields });
        },
        [t],
    );
}
