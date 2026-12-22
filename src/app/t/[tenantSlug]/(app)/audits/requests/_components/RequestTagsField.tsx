'use client';

/**
 * THE FIRM'S TAGS ON ONE REQUEST (Infleqt Audit 4Uh, #6451; owner decisions
 * 128-131), in the request page's facts column. Firm only: the client's page
 * has no such fact.
 *
 * A tag is put on by picking one the workspace already uses or by typing a
 * new one; it is taken off through the undo window, and putting it on again
 * inside that window calls the removal off. Adding and removing are offered
 * only on the request's own `tagsEditable`, the server's answer to whether this
 * viewer may tag it now (fieldwork, audit not closed).
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, X } from 'lucide-react';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { IconAction } from '@/components/ui/icon-action';
import { StatusBadge } from '@/components/ui/status-badge';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    REQUEST_TAG_CAP,
    REQUEST_TAG_MAX_CHARS,
    hasTag,
    tagKeyOf,
    tagLabelOf,
    type RequestTagView,
    type WorkspaceTag,
} from '@/lib/audit-evidence-requests/tags';

import { EVIDENCE_REQUESTS_ENDPOINT, refusalMessage } from './request-types';
import { usePendingRemovals } from './use-pending-removals';

export const REQUEST_TAGS_ENDPOINT = `${EVIDENCE_REQUESTS_ENDPOINT}/tags`;

/** The workspace tags not already on the request, as picker options, most used first. */
export function tagOptions(workspace: readonly WorkspaceTag[], held: readonly RequestTagView[]): ComboboxOption[] {
    return workspace.filter((w) => !held.some((h) => h.key === w.key)).map((w) => ({ value: w.key, label: w.label }));
}

export function RequestTagsField({
    requestId,
    tags,
    editable,
    onReload,
}: {
    requestId: string;
    tags: readonly RequestTagView[];
    editable: boolean;
    /** Read the request again after a change. */
    onReload: () => Promise<unknown> | void;
}) {
    const t = useTranslations('requestTags');
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const apiUrl = useTenantApiUrl();
    const base = `${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(requestId)}/tags`;
    const { data: workspace, mutate: reloadWorkspace } = useTenantSWR<{ tags: WorkspaceTag[] }>(
        editable ? REQUEST_TAGS_ENDPOINT : null,
    );
    const { hidden, ...removals } = usePendingRemovals(base);
    const [busy, setBusy] = useState(false);

    const shown = useMemo(() => tags.filter((x) => !hidden.has(x.id)), [tags, hidden]);
    const full = shown.length >= REQUEST_TAG_CAP;
    const options = useMemo(() => tagOptions(workspace?.tags ?? [], shown), [workspace, shown]);

    const add = async (raw: string): Promise<boolean> => {
        const label = tagLabelOf(raw);
        if (!label) return false;
        if (label.length > REQUEST_TAG_MAX_CHARS) {
            toast.error(t('tooLong', { max: REQUEST_TAG_MAX_CHARS }));
            return false;
        }
        if (hasTag(shown, label)) return true;
        // Still on the request while its Undo window runs: nothing to send, only the removal to call off.
        const leaving = tags.find((x) => hidden.has(x.id) && x.key === tagKeyOf(label));
        if (leaving && removals.putBack(leaving.id)) return true;
        setBusy(true);
        try {
            const res = await fetch(apiUrl(base), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ label }),
            });
            if (!res.ok) {
                toast.error(await refusalMessage(res, t('addFailed')));
                return false;
            }
            await Promise.all([onReload(), reloadWorkspace()]);
            return true;
        } catch {
            toast.error(t('addFailed'));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const removeTag = (tag: RequestTagView) => {
        const removal = removals.begin(tag.id);
        const toastId = triggerUndoToast({
            message: t('removed', { tag: tag.label }),
            undoMessage: t('undo'),
            action: async () => {
                if (!removal.commit()) return;
                const res = await fetch(apiUrl(`${base}/${encodeURIComponent(tag.id)}`), { method: 'DELETE' });
                if (!res.ok) throw new Error(await refusalMessage(res, t('removeFailed')));
                await onReload();
                removals.show(tag.id);
            },
            undoAction: () => removals.show(tag.id),
            onError: () => {
                removals.show(tag.id);
                toast.error(t('removeFailed'));
            },
        });
        removal.behind(toastId);
    };

    return (
        <div className="space-y-tight" id="evidence-request-tags">
            {shown.length === 0 ? (
                <span className="text-content-muted">{t('none')}</span>
            ) : (
                <ul className="flex flex-wrap gap-tight" aria-label={t('label')}>
                    {shown.map((tag) => (
                        <li key={tag.id} className="inline-flex items-center gap-tight">
                            <StatusBadge variant="info" tone="subtle" icon={null} id={`evidence-request-tag-${tag.id}`}>
                                {tag.label}
                            </StatusBadge>
                            {editable && (
                                <IconAction
                                    variant="ghost"
                                    icon={<X className="size-3.5" aria-hidden />}
                                    label={t('remove', { tag: tag.label })}
                                    onClick={() => removeTag(tag)}
                                    id={`evidence-request-tag-${tag.id}-remove`}
                                />
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {editable &&
                (full ? (
                    <p className="text-sm text-content-muted" id="evidence-request-tags-full">
                        {t('full', { max: REQUEST_TAG_CAP })}
                    </p>
                ) : (
                    <Combobox
                        id="evidence-request-tag-add"
                        options={options}
                        selected={null}
                        setSelected={(o) => {
                            const picked = o ? workspace?.tags.find((w) => w.key === o.value) : undefined;
                            if (picked) void add(picked.label);
                        }}
                        placeholder={t('add')}
                        searchPlaceholder={t('searchPlaceholder')}
                        emptyState={t('emptySearch')}
                        createLabel={(search) => t('create', { tag: tagLabelOf(search) })}
                        onCreate={add}
                        icon={<Plus className="size-4" aria-hidden />}
                        forceDropdown
                        buttonProps={{ disabled: busy }}
                    />
                ))}
        </div>
    );
}

/**
 * The new-request form's tags (4Uh): picked from the workspace's tags or
 * typed, sent with the request when it is saved. A request being edited
 * changes its tags on its page, where each is put on or taken off at once.
 */
export function RequestFormTags({
    labels,
    onChange,
}: {
    labels: readonly string[];
    onChange: (next: string[]) => void;
}) {
    const t = useTranslations('requestTags');
    const toast = useToast();
    const { data: workspace } = useTenantSWR<{ tags: WorkspaceTag[] }>(REQUEST_TAGS_ENDPOINT);
    // Each key's label: the workspace's own spelling, else as typed here.
    const labelOf = useMemo(() => {
        const seen = new Map<string, string>();
        for (const w of workspace?.tags ?? []) seen.set(w.key, w.label);
        for (const l of labels) {
            const key = tagLabelOf(l).toLowerCase();
            if (!seen.has(key)) seen.set(key, l);
        }
        return seen;
    }, [workspace, labels]);
    const options = useMemo<ComboboxOption[]>(() => [...labelOf].map(([value, label]) => ({ value, label })), [labelOf]);
    const selected = options.filter((o) => labels.some((l) => tagLabelOf(l).toLowerCase() === o.value));
    return (
        <FormField label={t('label')} hint={t('formHint', { max: REQUEST_TAG_CAP })}>
            <Combobox
                id="evidence-request-tags"
                multiple
                options={options}
                selected={selected}
                setSelected={(next) =>
                    onChange(
                        next
                            .slice(0, REQUEST_TAG_CAP)
                            .map((o) => labelOf.get(o.value))
                            .filter((l): l is string => typeof l === 'string'),
                    )
                }
                maxSelected={REQUEST_TAG_CAP}
                placeholder={t('add')}
                searchPlaceholder={t('searchPlaceholder')}
                emptyState={t('emptySearch')}
                createLabel={(search) => t('create', { tag: tagLabelOf(search) })}
                onCreate={async (search) => {
                    const label = tagLabelOf(search);
                    if (!label) return false;
                    if (label.length > REQUEST_TAG_MAX_CHARS) {
                        toast.error(t('tooLong', { max: REQUEST_TAG_MAX_CHARS }));
                        return false;
                    }
                    if (labels.length >= REQUEST_TAG_CAP) return false;
                    if (!labels.some((l) => tagLabelOf(l).toLowerCase() === label.toLowerCase())) onChange([...labels, label]);
                    return true;
                }}
                matchTriggerWidth
                forceDropdown
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}
