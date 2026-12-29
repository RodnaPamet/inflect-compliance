'use client';

/* TODO(swr-migration): fetch-on-mount + setState, matching the parent
 * EntraProviderWizard. Migrate together to useTenantSWR. */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Trash } from '@inflect/ui/components/ui/icons/glyphs/trash';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { NumberStepper } from '@/components/ui/number-stepper';
import { StatusBadge } from '@/components/ui/status-badge';
import { InlineNotice } from '@/components/ui/inline-notice';
import { EmptyState } from '@/components/ui/empty-state';
import { Heading } from '@/components/ui/typography';
import { Tooltip } from '@/components/ui/tooltip';
import { useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { useWithoutHeld } from '@/lib/hooks/pending-removals';
import { ENTRA_MAPPABLE_ROLES } from '@/app-layer/schemas/entra-group-mapping.schemas';
import { PM_ROLE_LAYER } from '@/lib/modules/role-layers';
import { usePermissions, useTenantContext } from '@/lib/tenant-context-provider';
import { isOwnerManagedRole } from '@/lib/roles';
import { apiErrorMessage, validationIssueFields } from '@/lib/api-error';
import { extractMutationError } from '@/lib/mutations';

interface GroupMapping {
    id: string;
    aadGroupId: string;
    aadGroupName: string | null;
    role: string;
    /** The role the group also gives in Islestone; null or absent: none. */
    pmRole?: string | null;
    priority: number;
}

/** The option that stands for "this group gives no role in the module". */
const NO_MODULE_ROLE = 'NONE';

/** What an open undo toast is about: a group has one mapping, and its id is stored in lower case. */
const removalOf = (listUrl: string, group: string) => `${listUrl}#${group.toLowerCase()}`;

/**
 * EI-2 — manage the tenant's Entra security-group → role mappings. At
 * sign-in (EI-3) a user's resolved groups are matched against these rows to
 * sync their membership role. OWNER is intentionally not offered — ownership
 * stays manually granted. AI_ADMIN is offered to an OWNER only, and only an
 * OWNER may remove such a mapping (#3699 deploy 2; the API enforces both).
 *
 * Where the workspace holds Islestone, a mapping may also name a role in it
 * (part 8.3b): a field of the add row, and a picker on each mapping that saves
 * at once, as the members page's does. The members key is asked, here and by
 * the API. The rule stands in words above the list.
 */
export function GroupMappingsSection({ apiUrl }: { apiUrl: (path: string) => string }) {
    const t = useTranslations('admin');
    const tRoles = useTranslations('roles');
    const tModules = useTranslations('modules');
    const roleLabel = useCallback(
        (r: string) => (tRoles.has(r) ? tRoles(r) : r),
        [tRoles],
    );
    const { owner_management: canManageOwnerRoles, members: canManageMembers } = usePermissions().admin;
    const holdsPm = useTenantContext().modules.pm === true;
    const pmName = tModules(`names.${PM_ROLE_LAYER.module}`);
    const pmRoleOptions = useMemo(
        () => [
            { value: NO_MODULE_ROLE, label: t('entra.mappings.moduleRoleNone') },
            ...PM_ROLE_LAYER.groupRoles.map((r) => ({ value: r, label: t(`members.moduleRole.roles.${r}`) })),
        ],
        [t],
    );
    const pmRoleOption = (r: string | null | undefined) =>
        pmRoleOptions.find((o) => o.value === (r ?? NO_MODULE_ROLE)) ?? pmRoleOptions[0];
    const roleOptions = useMemo(
        () =>
            ENTRA_MAPPABLE_ROLES.filter((r) => canManageOwnerRoles || !isOwnerManagedRole(r)).map((r) => ({
                value: r,
                label: roleLabel(r),
            })),
        [canManageOwnerRoles, roleLabel],
    );
    const listUrl = apiUrl('/sso/entra/group-mappings');
    const [read, setRead] = useState<GroupMapping[]>([]);
    const rows = useWithoutHeld(listUrl, read);
    const [groupId, setGroupId] = useState('');
    const [groupName, setGroupName] = useState('');
    const [role, setRole] = useState<string>('READER');
    const [pmRole, setPmRole] = useState<string | null>(null);
    const [savingPmRoleId, setSavingPmRoleId] = useState<string | null>(null);
    const [priority, setPriority] = useState(0);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // A failed read is not "No group mappings yet" (#4869).
    const [loadError, setLoadError] = useState(false);
    const triggerUndoToast = useToastWithUndo();

    const load = useCallback(async () => {
        setLoadError(false);
        try {
            const res = await fetch(listUrl);
            if (!res.ok) {
                setLoadError(true);
                return;
            }
            setRead(await res.json());
        } catch {
            setLoadError(true);
        }
    }, [listUrl]);

    // eslint-disable-next-line react-hooks/set-state-in-effect
    useEffect(() => { void load(); }, [load]);

    const add = useCallback(async () => {
        setSaving(true);
        setError(null);
        const clear = () => {
            setGroupId('');
            setGroupName('');
            setRole('READER');
            setPmRole(null);
            setPriority(0);
        };
        const group = groupId.trim();
        const stored = read.find((r) => r.aadGroupId.toLowerCase() === group.toLowerCase());
        // Added again while the undo toast is open: the server still has it, so its removal is called off. Where
        // something else is now said of the group, the server answers that it is mapped already, and it is shown.
        if (takeBackRemoval(removalOf(listUrl, group)) && stored) {
            const same =
                stored.role === role &&
                (stored.pmRole ?? null) === pmRole &&
                stored.priority === priority &&
                [stored.aadGroupName ?? '', ''].includes(groupName.trim());
            if (same) {
                clear();
                setSaving(false);
                return;
            }
        }
        try {
            const res = await fetch(listUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    aadGroupId: group,
                    aadGroupName: groupName.trim() || undefined,
                    role,
                    ...(pmRole ? { pmRole } : {}),
                    priority,
                }),
            });
            if (!res.ok) {
                // Worded from what the server said, not guessed from the
                // status (#4869): a 403 is usually the Owner-only AI admin
                // rule, and the server's sentence names it.
                const body = await res.json().catch(() => null);
                const fields = validationIssueFields(body);
                setError(
                    res.status === 409
                        ? t('entra.mappings.errExists')
                        : fields.includes('aadGroupId')
                          ? t('entra.mappings.errInvalidGuid')
                          : fields.length > 0
                            ? t('entra.mappings.errInvalid')
                            : apiErrorMessage(body, t('entra.mappings.errAddFailed')),
                );
                return;
            }
            clear();
            await load();
        } catch {
            setError(t('entra.mappings.errNetwork'));
        } finally {
            setSaving(false);
        }
    }, [listUrl, read, groupId, groupName, role, pmRole, priority, load, t]);

    const changePmRole = useCallback(
        async (m: GroupMapping, next: string | null) => {
            setSavingPmRoleId(m.id);
            setError(null);
            const failed = t('entra.mappings.errModuleRole', { module: pmName });
            try {
                const res = await fetch(apiUrl(`/sso/entra/group-mappings/${m.id}`), {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ pmRole: next }),
                });
                if (!res.ok) {
                    setError(apiErrorMessage(await res.json().catch(() => null), failed));
                    return;
                }
                setRead((rs) => rs.map((r) => (r.id === m.id ? { ...r, pmRole: next } : r)));
            } catch {
                setError(failed);
            } finally {
                setSavingPmRoleId(null);
            }
        },
        [apiUrl, pmName, t],
    );

    const remove = useCallback(
        (m: GroupMapping) => {
            const without = (rs: GroupMapping[]) => rs.filter((r) => r.id !== m.id);
            triggerUndoToast({
                subject: removalOf(listUrl, m.aadGroupId),
                removedFrom: [{ key: listUrl, without }],
                message: t('entra.mappings.removed', { name: m.aadGroupName ?? m.aadGroupId }),
                undoMessage: t('entra.mappings.undo'),
                action: async () => {
                    const res = await fetch(apiUrl(`/sso/entra/group-mappings/${m.id}`), {
                        method: 'DELETE',
                    });
                    // fetch only rejects on network error — surface HTTP failures
                    // so onError fires and the row is shown again.
                    if (!res.ok && res.status !== 404) {
                        const refusal: unknown = await res.json().catch(() => null);
                        throw new Error(apiErrorMessage(refusal, t('entra.mappings.errRemove')));
                    }
                    setRead(without);
                },
                onError: (err) => {
                    // The server's reason when it gave one (#4987).
                    setError(extractMutationError(err, t('entra.mappings.errRemove')));
                    void load();
                },
            });
        },
        [apiUrl, listUrl, triggerUndoToast, load, t],
    );

    return (
        <Card className="space-y-default p-6">
            <Heading level={3}>{t('entra.mappings.title')}</Heading>
            <p className="text-sm text-content-muted">
                {t('entra.mappings.description')}
            </p>
            {holdsPm && (
                <p id="entra-mappings-module-rule" className="text-sm text-content-muted">
                    {t('entra.mappings.moduleRoleRule', { module: pmName })}
                </p>
            )}

            {error && <InlineNotice variant="error">{error}</InlineNotice>}

            {loadError ? (
                <InlineNotice variant="error" id="entra-mappings-load-error">
                    {t('entra.mappings.loadFailed')}
                </InlineNotice>
            ) : rows.length === 0 ? (
                <EmptyState
                    title={t('entra.mappings.emptyTitle')}
                    description={t('entra.mappings.emptyDesc')}
                />
            ) : (
                <ul className="divide-y divide-border-subtle rounded-md border border-border-subtle">
                    {rows.map((m) => (
                        <li key={m.id} className="flex flex-wrap items-center gap-default px-4 py-default">
                            <div className="min-w-0 flex-1 basis-40">
                                <div className="truncate text-sm font-medium text-content-default">
                                    {m.aadGroupName ?? m.aadGroupId}
                                </div>
                                {m.aadGroupName && (
                                    <div className="truncate font-mono text-xs text-content-muted">
                                        {m.aadGroupId}
                                    </div>
                                )}
                            </div>
                            <StatusBadge variant="neutral">{roleLabel(m.role)}</StatusBadge>
                            {holdsPm && (
                                <Combobox
                                    hideSearch
                                    id={`entra-mapping-module-role-${m.id}`}
                                    options={pmRoleOptions}
                                    selected={pmRoleOption(m.pmRole)}
                                    setSelected={(opt) => {
                                        const next = !opt || opt.value === NO_MODULE_ROLE ? null : opt.value;
                                        if (next !== (m.pmRole ?? null)) void changePmRole(m, next);
                                    }}
                                    matchTriggerWidth
                                    disabled={
                                        !canManageMembers ||
                                        savingPmRoleId !== null ||
                                        (!canManageOwnerRoles && isOwnerManagedRole(m.role))
                                    }
                                    buttonProps={{
                                        className: 'text-xs py-1 px-2 w-36',
                                        'aria-label': t('entra.mappings.moduleRoleAria', {
                                            module: pmName,
                                            name: m.aadGroupName ?? m.aadGroupId,
                                        }),
                                    }}
                                />
                            )}
                            <span className="w-20 text-right text-xs text-content-muted">
                                {t('entra.mappings.priorityBadge', { priority: m.priority })}
                            </span>
                            <Tooltip
                                content={t('entra.mappings.ownerOnlyMapping', { role: roleLabel(m.role) })}
                                disabled={canManageOwnerRoles || !isOwnerManagedRole(m.role)}
                            >
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    icon={<Trash />}
                                    aria-label={t('entra.mappings.removeAria', { name: m.aadGroupName ?? m.aadGroupId })}
                                    disabled={!canManageOwnerRoles && isOwnerManagedRole(m.role)}
                                    onClick={() => remove(m)}
                                />
                            </Tooltip>
                        </li>
                    ))}
                </ul>
            )}

            {/* Add-mapping row */}
            <div
                className={
                    holdsPm
                        ? 'grid grid-cols-1 gap-default sm:grid-cols-2 sm:items-end xl:grid-cols-[1fr_1fr_auto_auto_auto_auto]'
                        : 'grid grid-cols-1 gap-default sm:grid-cols-[1fr_1fr_auto_auto_auto] sm:items-end'
                }
            >
                <FormField label={t('entra.mappings.groupObjectId')}>
                    <Input
                        id="entra-mapping-group-id"
                        placeholder="00000000-0000-0000-0000-000000000000"
                        value={groupId}
                        onChange={(e) => setGroupId(e.target.value)}
                    />
                </FormField>
                <FormField label={t('entra.mappings.displayName')}>
                    <Input
                        id="entra-mapping-group-name"
                        placeholder={t('entra.mappings.displayNamePlaceholder')}
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                    />
                </FormField>
                <FormField label={t('entra.mappings.role')} hint={t('entra.mappings.roleHint')}>
                    <Combobox
                        id="entra-mapping-role"
                        options={roleOptions}
                        selected={roleOptions.find((o) => o.value === role) ?? roleOptions[0]}
                        setSelected={(opt) => setRole(opt?.value ?? 'READER')}
                        matchTriggerWidth
                    />
                </FormField>
                {holdsPm && (
                    <FormField label={t('members.moduleRole.column', { module: pmName })}>
                        <Combobox
                            hideSearch
                            id="entra-mapping-module-role"
                            options={pmRoleOptions}
                            selected={pmRoleOption(pmRole)}
                            setSelected={(opt) => setPmRole(!opt || opt.value === NO_MODULE_ROLE ? null : opt.value)}
                            matchTriggerWidth
                            disabled={!canManageMembers}
                        />
                    </FormField>
                )}
                <FormField label={t('entra.mappings.priority')}>
                    <NumberStepper value={priority} onChange={setPriority} min={0} max={1000} />
                </FormField>
                <Button
                    variant="primary"
                    id="entra-mapping-add"
                    onClick={add}
                    disabled={saving || !groupId.trim()}
                >
                    {saving ? t('entra.mappings.adding') : t('entra.mappings.addMapping')}
                </Button>
            </div>
            {/* AI_ADMIN never wins an equal-priority tie against a role it does
                not contain (`TIE_DECIDABLE_AGAINST`): say so, visibly, while
                the priority is being chosen. */}
            {role === 'AI_ADMIN' && (
                <InlineNotice variant="info">{t('entra.mappings.aiAdminTieHint')}</InlineNotice>
            )}
        </Card>
    );
}
