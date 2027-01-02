'use client';

/**
 * THE JOINER'S DEPARTMENT MAP, on the joiner pass report, over
 * `/admin/identity-entitlement-map`.
 *
 * A new starter's account is created in the security group their HR
 * department maps to, else in the fallback group. Until this section existed
 * nothing in the product wrote either, so a pass could only refuse
 * `NO_DEPARTMENT_MAP` / `NO_DEFAULT_GROUP` and no owner could clear it.
 *
 * The department is HR's text, matched exactly: the form sends what was typed,
 * spaces included, and the server refuses a blank one. A removal waits in its
 * undo window before the DELETE is sent; meanwhile the row is hidden and no
 * rule can be added, so the delayed DELETE cannot remove a rule added after it.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { DataTable, createColumns } from '@/components/ui/table';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** `ENTITLEMENT_MAP_LIMITS`, repeated for the inputs; the server holds the real ones. */
const LIMITS = { department: 200, groupId: 512, groupName: 256 } as const;

interface MapRule {
    department: string;
    groupId: string;
    groupName: string | null;
    updatedAt: string;
}

interface MapState {
    rules: MapRule[];
    defaultGroup: { groupId: string; groupName: string | null } | null;
}

const PATH = '/admin/identity-entitlement-map';

export function DepartmentMapSection() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const { data, error, isLoading, mutate } = useTenantSWR<MapState>(PATH);

    const [editing, setEditing] = useState<MapRule | 'new' | null>(null);
    const [editingDefault, setEditingDefault] = useState(false);
    const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());

    /** One write; null on success, else the sentence to show. */
    const send = async (path: string, method: 'PUT' | 'DELETE', body: unknown): Promise<string | null> => {
        try {
            const res = await fetch(apiUrl(path), {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                return apiErrorMessage(payload, t('joinerPasses.map.failed'));
            }
        } catch {
            return t('joinerPasses.map.failed');
        }
        await mutate();
        return null;
    };

    const removeRule = (department: string) => {
        setRemoving((prev) => new Set(prev).add(department));
        const shown = () =>
            setRemoving((prev) => {
                const next = new Set(prev);
                next.delete(department);
                return next;
            });
        triggerUndoToast({
            message: t('joinerPasses.map.removing', { department }),
            undoMessage: t('joinerPasses.map.undo'),
            action: async () => {
                const failure = await send(PATH, 'DELETE', { department });
                if (failure !== null) throw new Error(failure);
            },
            undoAction: shown,
            onCommit: shown,
            onError: (err) => {
                shown();
                toast.error(err instanceof Error ? err.message : t('joinerPasses.map.failed'));
            },
        });
    };

    const rules = useMemo(
        () => (data?.rules ?? []).filter((r) => !removing.has(r.department)),
        [data, removing],
    );

    // Not memoised: the actions close over this render's `removeRule`.
    const columns = createColumns<MapRule>([
                {
                    accessorKey: 'department',
                    header: t('joinerPasses.map.colDepartment'),
                    // HR's text as stored: a trailing space is part of the match.
                    cell: ({ row }) => (
                        <span className="whitespace-pre-wrap font-medium text-content-emphasis">
                            {row.original.department}
                        </span>
                    ),
                },
                {
                    id: 'group',
                    header: t('joinerPasses.map.colGroup'),
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            {row.original.groupName && (
                                <div className="text-sm text-content-emphasis">{row.original.groupName}</div>
                            )}
                            <div className="break-all font-mono text-xs text-content-muted">{row.original.groupId}</div>
                        </div>
                    ),
                },
                {
                    id: 'actions',
                    header: t('joinerPasses.map.colActions'),
                    cell: ({ row }) => (
                        <div className="flex flex-wrap gap-tight">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => setEditing(row.original)}
                                data-testid="joiner-map-edit"
                            >
                                {t('joinerPasses.map.edit')}
                            </Button>
                            <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                onClick={() => removeRule(row.original.department)}
                                data-testid="joiner-map-remove"
                            >
                                {t('joinerPasses.map.remove')}
                            </Button>
                        </div>
                    ),
                },
            ]);

    const fallback = data?.defaultGroup ?? null;

    return (
        <Card>
            <div className="space-y-default" id="joiner-department-map">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <Heading level={2}>{t('joinerPasses.map.title')}</Heading>
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        icon={<Plus />}
                        // While a removal waits, a rule added for that department
                        // would be the one the delayed DELETE removes.
                        disabled={!data || removing.size > 0}
                        onClick={() => setEditing('new')}
                        data-testid="joiner-map-add"
                    >
                        {t('joinerPasses.map.add')}
                    </Button>
                </div>
                <p className="text-sm text-content-muted">{t('joinerPasses.map.intro')}</p>

                {error && !data ? (
                    <InlineNotice variant="error">{t('joinerPasses.map.loadFailed')}</InlineNotice>
                ) : (
                    <DataTable
                        data-testid="joiner-department-map-table"
                        data={rules}
                        columns={columns}
                        getRowId={(r) => r.department}
                        selectionEnabled={false}
                        emptyState={isLoading ? t('joinerPasses.loading') : t('joinerPasses.map.empty')}
                    />
                )}

                {data && (
                    <div className="space-y-compact border-t border-border-subtle pt-default">
                        <Heading level={3}>{t('joinerPasses.map.fallbackTitle')}</Heading>
                        <p className="text-sm text-content-muted">{t('joinerPasses.map.fallbackIntro')}</p>
                        {fallback ? (
                            <div className="text-sm" data-testid="joiner-map-fallback">
                                {fallback.groupName && (
                                    <div className="text-content-emphasis">{fallback.groupName}</div>
                                )}
                                <div className="break-all font-mono text-xs text-content-muted">{fallback.groupId}</div>
                            </div>
                        ) : (
                            <p className="text-sm text-content-muted" data-testid="joiner-map-fallback-none">
                                {t('joinerPasses.map.fallbackNone')}
                            </p>
                        )}
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setEditingDefault(true)}
                            data-testid="joiner-map-fallback-edit"
                        >
                            {fallback ? t('joinerPasses.map.fallbackChange') : t('joinerPasses.map.fallbackSet')}
                        </Button>
                    </div>
                )}
            </div>

            {editing !== null && (
                <GroupModal
                    title={editing === 'new' ? t('joinerPasses.map.addTitle') : t('joinerPasses.map.editTitle')}
                    department={editing === 'new' ? '' : editing.department}
                    departmentFixed={editing !== 'new'}
                    groupId={editing === 'new' ? '' : editing.groupId}
                    groupName={editing === 'new' ? '' : (editing.groupName ?? '')}
                    onClose={() => setEditing(null)}
                    onSubmit={async ({ department, groupId, groupName }) => {
                        const failure = await send(PATH, 'PUT', {
                            department,
                            groupId: groupId.trim(),
                            groupName: groupName.trim() === '' ? null : groupName.trim(),
                        });
                        if (failure !== null) return failure;
                        setEditing(null);
                        toast.success(t('joinerPasses.map.saved'));
                        return null;
                    }}
                />
            )}

            {editingDefault && (
                <GroupModal
                    title={t('joinerPasses.map.fallbackTitle')}
                    groupId={fallback?.groupId ?? ''}
                    groupName={fallback?.groupName ?? ''}
                    nameRequired
                    onClose={() => setEditingDefault(false)}
                    onClear={
                        fallback
                            ? async () => {
                                  const failure = await send(`${PATH}/default`, 'PUT', { group: null });
                                  if (failure !== null) return failure;
                                  setEditingDefault(false);
                                  toast.success(t('joinerPasses.map.fallbackCleared'));
                                  return null;
                              }
                            : undefined
                    }
                    onSubmit={async ({ groupId, groupName }) => {
                        const failure = await send(`${PATH}/default`, 'PUT', {
                            group: { groupId: groupId.trim(), groupName: groupName.trim() },
                        });
                        if (failure !== null) return failure;
                        setEditingDefault(false);
                        toast.success(t('joinerPasses.map.saved'));
                        return null;
                    }}
                />
            )}
        </Card>
    );
}

interface GroupFields {
    department: string;
    groupId: string;
    groupName: string;
}

/**
 * Add or change a rule (with a department), or the fallback group (without).
 * The server decides whether the values are usable; its sentence is shown.
 */
function GroupModal({
    title,
    department: initialDepartment,
    departmentFixed = false,
    groupId: initialGroupId,
    groupName: initialGroupName,
    nameRequired = false,
    onClose,
    onSubmit,
    onClear,
}: {
    title: string;
    /** Absent for the fallback group, which has no department. */
    department?: string;
    departmentFixed?: boolean;
    groupId: string;
    groupName: string;
    nameRequired?: boolean;
    onClose: () => void;
    onSubmit: (fields: GroupFields) => Promise<string | null>;
    onClear?: () => Promise<string | null>;
}) {
    const t = useTranslations('admin');
    const withDepartment = initialDepartment !== undefined;
    const [department, setDepartment] = useState(initialDepartment ?? '');
    const [groupId, setGroupId] = useState(initialGroupId);
    const [groupName, setGroupName] = useState(initialGroupName);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const run = async (act: () => Promise<string | null>) => {
        setBusy(true);
        setFailure(null);
        const result = await act();
        if (result === null) return;
        setFailure(result);
        setBusy(false);
    };

    const ready =
        groupId.trim() !== '' &&
        (!withDepartment || department.trim() !== '') &&
        (!nameRequired || groupName.trim() !== '');

    return (
        <Modal showModal setShowModal={(o) => (o ? null : onClose())} size="md" preventDefaultClose={busy}>
            <Modal.Header title={title} description={t('joinerPasses.map.formIntro')} />
            <Modal.Body>
                <div className="space-y-default" data-testid="joiner-map-form">
                    {withDepartment && (
                        <FormField
                            label={t('joinerPasses.map.departmentLabel')}
                            description={t('joinerPasses.map.departmentHint')}
                            required
                        >
                            <Input
                                id="joiner-map-department"
                                value={department}
                                maxLength={LIMITS.department}
                                disabled={departmentFixed}
                                onChange={(e) => setDepartment(e.target.value)}
                            />
                        </FormField>
                    )}
                    <FormField
                        label={t('joinerPasses.map.groupIdLabel')}
                        description={t('joinerPasses.map.groupIdHint')}
                        required
                    >
                        <Input
                            id="joiner-map-group-id"
                            value={groupId}
                            maxLength={LIMITS.groupId}
                            onChange={(e) => setGroupId(e.target.value)}
                        />
                    </FormField>
                    <FormField
                        label={t('joinerPasses.map.groupNameLabel')}
                        description={t('joinerPasses.map.groupNameHint')}
                        required={nameRequired}
                    >
                        <Input
                            id="joiner-map-group-name"
                            value={groupName}
                            maxLength={LIMITS.groupName}
                            onChange={(e) => setGroupName(e.target.value)}
                        />
                    </FormField>
                    {failure && (
                        <InlineNotice variant="error" icon={null} data-testid="joiner-map-form-error">
                            {failure}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                {onClear && (
                    <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={busy}
                        onClick={() => void run(onClear)}
                        data-testid="joiner-map-fallback-clear"
                        text={t('joinerPasses.map.fallbackClear')}
                    />
                )}
                <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose} text={t('joinerPasses.map.cancel')} />
                <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={busy || !ready}
                    loading={busy}
                    onClick={() => void run(() => onSubmit({ department, groupId, groupName }))}
                    data-testid="joiner-map-save"
                    text={t('joinerPasses.map.save')}
                />
            </Modal.Footer>
        </Modal>
    );
}
