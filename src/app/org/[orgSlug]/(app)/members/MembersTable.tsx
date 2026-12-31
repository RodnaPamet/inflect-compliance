'use client';

import { useFirmOrgRoleLabel } from '@/lib/edition/use-firm-role-label';
import { useOrgEdition } from '@/lib/org-context-provider';
import { useMemo, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus, Mail, UserMinus, Shield, AlertTriangle, X } from 'lucide-react';

import { ListPageShell } from '@/components/layout/ListPageShell';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableEmptyState } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { Modal } from '@/components/ui/modal';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Heading } from '@/components/ui/typography';
import { isOrgAdminTier, isOrgOwner } from '@/lib/org-roles';
import { ShadedRow } from '@/components/ui/shaded-row';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { LeaverAccessNotice } from '@/components/members/LeaverAccessNotice';

interface MemberRow {
    membershipId: string;
    userId: string;
    /** ORG_OWNER is read since #4576 (deploy 1); nothing on this page writes it. */
    role: 'ORG_OWNER' | 'ORG_ADMIN' | 'ORG_READER';
    joinedAt: string;
    user: {
        id: string;
        email: string;
        name: string | null;
    };
}

interface Props {
    orgSlug: string;
    currentUserId: string;
    /** The viewer's own org role: an owner's row is changed only by an owner. */
    viewerRole: 'ORG_OWNER' | 'ORG_ADMIN' | 'ORG_READER';
    rows: MemberRow[];
    invites: PendingInviteRow[];
}

export interface PendingInviteRow {
    id: string;
    email: string;
    role: 'ORG_ADMIN' | 'ORG_READER';
    expiresAt: string;
    createdAt: string;
    invitedBy: { id: string; name: string | null; email: string | null } | null;
}

const ROLE_VARIANT: Record<MemberRow['role'], 'error' | 'info' | 'warning'> = {
    ORG_OWNER: 'warning',
    ORG_ADMIN: 'error',
    ORG_READER: 'info',
};

const ROLE_LABEL_KEY: Record<MemberRow['role'], string> = {
    ORG_OWNER: 'members.roleOrgOwner',
    ORG_ADMIN: 'members.roleOrgAdmin',
    ORG_READER: 'members.roleOrgReader',
};

/**
 * A role's name on this page: the firm's word in an audit firm (Infleqt Audit
 * 1c), the page's own word everywhere else.
 */
function useOrgRoleLabel(): (role: MemberRow['role']) => string {
    const t = useTranslations('org');
    const firmRole = useFirmOrgRoleLabel();
    return useCallback((role: MemberRow['role']) => firmRole(role) ?? t(ROLE_LABEL_KEY[role]), [firmRole, t]);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The refusals the membership usecases NAME (#4848), shown in the reader's
 * language from `members.refused.<reason>` rather than as the server's English
 * sentence, which used to print stored role values such as ORG_ADMIN.
 */
const MEMBER_REFUSALS = [
    'LAST_ORG_OWNER',
    'LAST_ORG_ADMIN',
    'OWNER_MEMBERSHIP_NEEDS_OWNER',
    'ORG_MEMBER_CHANGED_MEANWHILE',
    'CLIENT_OWNERSHIP_NEEDS_HANDOVER',
    'BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE',
] as const;

type OrgTranslate = ReturnType<typeof useTranslations>;

/**
 * What to say when a membership request fails: the named refusal, else the
 * server's own sentence, else this action's fallback. Never the HTTP status,
 * which said nothing a person could act on.
 */
async function refusalMessage(res: Response, t: OrgTranslate, fallbackKey: string): Promise<string> {
    try {
        const body = (await res.json()) as { error?: { message?: unknown; details?: { reason?: unknown } } };
        const reason = body?.error?.details?.reason;
        if (typeof reason === 'string' && (MEMBER_REFUSALS as readonly string[]).includes(reason)) {
            return t(`members.refused.${reason}`);
        }
        const message = body?.error?.message;
        if (typeof message === 'string' && message) return message;
    } catch {
        /* not JSON */
    }
    return t(fallbackKey);
}

export function MembersTable({ orgSlug, currentUserId, viewerRole, rows, invites }: Props) {
    const router = useRouter();
    const t = useTranslations('org');
    const roleLabel = useOrgRoleLabel();

    const [addOpen, setAddOpen] = useState(false);
    const [inviteOpen, setInviteOpen] = useState(false);
    const [removeTarget, setRemoveTarget] = useState<MemberRow | null>(null);
    const [roleTarget, setRoleTarget] = useState<MemberRow | null>(null);

    const columns = useMemo(
        () =>
            createColumns<MemberRow>([
                {
                    id: 'user',
                    header: t('members.colMember'),
                    cell: ({ row }) => (
                        <div className="flex flex-col">
                            <span
                                className="text-sm font-medium text-content-emphasis"
                                data-testid={`org-member-name-${row.original.userId}`}
                            >
                                {row.original.user.name ?? row.original.user.email}
                            </span>
                            {row.original.user.name && (
                                <span className="text-xs text-content-muted">
                                    {row.original.user.email}
                                </span>
                            )}
                        </div>
                    ),
                },
                {
                    id: 'role',
                    header: t('members.colRole'),
                    cell: ({ row }) => (
                        <StatusBadge variant={ROLE_VARIANT[row.original.role]}>
                            {roleLabel(row.original.role)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'joinedAt',
                    header: t('members.colJoined'),
                    cell: ({ row }) => (
                        <span className="text-xs text-content-subtle tabular-nums">
                            {formatDate(row.original.joinedAt)}
                        </span>
                    ),
                },
                {
                    id: 'actions',
                    header: '',
                    cell: ({ row }) => {
                        const isSelf = row.original.userId === currentUserId;
                        // An owner's membership is changed only by an owner (#4576).
                        const ownerLocked = isOrgOwner(row.original.role) && !isOrgOwner(viewerRole);
                        return (
                            <div className="flex justify-end gap-1.5">
                                <Tooltip
                                    content={
                                        isSelf
                                            ? t('members.cannotChangeOwnRole')
                                            : ownerLocked
                                              ? t('members.ownerNeedsOwner')
                                              : t('members.changeRoleFor', { email: row.original.user.email })
                                    }
                                >
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={isSelf || ownerLocked}
                                        onClick={() => setRoleTarget(row.original)}
                                        data-testid={`org-member-role-${row.original.userId}`}
                                    >
                                        <Shield className="size-3.5" aria-hidden="true" />
                                        {t('members.changeRole')}
                                    </Button>
                                </Tooltip>
                                <Tooltip
                                    content={
                                        isSelf
                                            ? t('members.cannotRemoveSelf')
                                            : ownerLocked
                                              ? t('members.ownerNeedsOwner')
                                              : t('members.removeUser', { email: row.original.user.email })
                                    }
                                >
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="text-content-error"
                                        disabled={isSelf || ownerLocked}
                                        onClick={() => setRemoveTarget(row.original)}
                                        data-testid={`org-member-remove-${row.original.userId}`}
                                    >
                                        <UserMinus
                                            className="size-3.5"
                                            aria-hidden="true"
                                        />
                                        {t('common.remove')}
                                    </Button>
                                </Tooltip>
                            </div>
                        );
                    },
                },
            ]),
        [currentUserId, viewerRole, t, roleLabel],
    );

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <div className="flex items-end justify-between gap-default flex-wrap">
                    <div>
                        <Heading level={1}>
                            {t('members.title')}
                        </Heading>
                        <p className="text-sm text-content-muted mt-1">
                            {t('members.subtitle', { count: rows.length })}
                        </p>
                    </div>
                    <div className="flex gap-tight">
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => setInviteOpen(true)}
                            data-testid="org-members-invite-button"
                        >
                            <Mail className="size-4" aria-hidden="true" />
                            {t('members.inviteByEmail')}
                        </Button>
                        <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            onClick={() => setAddOpen(true)}
                            data-testid="org-members-add-button"
                        >
                            <Plus className="size-4" aria-hidden="true" />
                            {t('members.addMember')}
                        </Button>
                    </div>
                </div>
            </ListPageShell.Header>
            <ListPageShell.Body>
                <DataTable<MemberRow>
                    fillBody
                    data={rows}
                    columns={columns}
                    getRowId={(r) => r.membershipId}
                    resourceName={(plural) => (plural ? t('members.resourceMembers') : t('members.resourceMember'))}
                    emptyState={
                        <TableEmptyState
                            title={t('members.emptyTitle')}
                            description={t('members.emptyDesc')}
                            icon={<Shield className="size-10" />}
                            action={{
                                label: t('members.addMember'),
                                onClick: () => setAddOpen(true),
                                variant: 'primary',
                            }}
                        />
                    }
                    data-testid="org-members-table"
                />

                {invites.length > 0 && (
                    <PendingInvitesSection
                        orgSlug={orgSlug}
                        invites={invites}
                        onMutate={() => router.refresh()}
                    />
                )}
            </ListPageShell.Body>

            <AddMemberModal
                orgSlug={orgSlug}
                open={addOpen}
                onClose={() => setAddOpen(false)}
                onSuccess={useCallback(() => {
                    setAddOpen(false);
                    router.refresh();
                }, [router])}
            />

            <InviteMemberModal
                orgSlug={orgSlug}
                open={inviteOpen}
                onClose={() => setInviteOpen(false)}
                onSuccess={useCallback(() => {
                    setInviteOpen(false);
                    router.refresh();
                }, [router])}
            />

            <RemoveMemberModal
                orgSlug={orgSlug}
                target={removeTarget}
                onClose={() => setRemoveTarget(null)}
                onSuccess={useCallback(() => {
                    setRemoveTarget(null);
                    router.refresh();
                }, [router])}
            />

            <ChangeRoleModal
                orgSlug={orgSlug}
                viewerIsOwner={isOrgOwner(viewerRole)}
                target={roleTarget}
                onClose={() => setRoleTarget(null)}
                onSuccess={useCallback(() => {
                    setRoleTarget(null);
                    router.refresh();
                }, [router])}
            />
        </ListPageShell>
    );
}

// ── Add member ────────────────────────────────────────────────────────

interface AddMemberModalProps {
    orgSlug: string;
    open: boolean;
    onClose: () => void;
    onSuccess: () => void;
}

function AddMemberModal({ orgSlug, open, onClose, onSuccess }: AddMemberModalProps) {
    const t = useTranslations('org');
    const roleLabel = useOrgRoleLabel();
    const [email, setEmail] = useState('');
    const [role, setRole] = useState<MemberRow['role']>('ORG_READER');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const reset = () => {
        setEmail('');
        setRole('ORG_READER');
        setError(null);
        setSubmitting(false);
    };

    const close = () => {
        reset();
        onClose();
    };

    const onSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = email.trim().toLowerCase();
        if (!EMAIL_RE.test(trimmed)) {
            setError(t('members.invalidEmail'));
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(`/api/org/${orgSlug}/members`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ userEmail: trimmed, role }),
            });
            if (!res.ok) {
                setError(await refusalMessage(res, t, 'members.failedAddMember'));
                setSubmitting(false);
                return;
            }
            reset();
            onSuccess();
        } catch {
                // A network failure's own message ("Failed to fetch") says
                // nothing a person can act on.
                setError(t('members.unexpectedAddMember'));
            setSubmitting(false);
        }
    };

    return (
        <Modal showModal={open} setShowModal={(o) => (o ? null : close())}>
            <Modal.Header title={t('members.addMemberTitle')} />
            <Modal.Body>
                <form
                    id="org-add-member-form"
                    onSubmit={onSubmit}
                    noValidate
                    className="space-y-default"
                    data-testid="org-add-member-form"
                >
                    {/* Owner decision (2026-11-01, #4848): keep the direct add,
                        and say what it does. It writes the membership now, with
                        no invitation, and an admin's fan-out to every workspace
                        runs with it. */}
                    <InlineNotice variant="info" icon={null}>
                        <span data-testid="org-add-member-joins-now">
                            {t('members.addMemberJoinsNow')}
                            {role === 'ORG_ADMIN' ? ` ${t('members.addMemberAdminReach')}` : ''}
                        </span>
                    </InlineNotice>
                    <FormField
                        label={t('members.emailLabel')}
                        description={t('members.addMemberEmailDesc')}
                        required
                    >
                        <Input
                            name="email"
                            type="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            autoComplete="off"
                            autoFocus
                            placeholder="alice@example.com"
                            data-testid="org-add-member-email"
                        />
                    </FormField>

                    <fieldset className="space-y-tight" data-testid="org-add-member-role-group">
                        <legend id="org-add-member-role-legend" className="text-sm font-medium text-content-emphasis">
                            {t('members.roleLegend')}
                        </legend>
                        <RadioGroup
                            value={role}
                            onValueChange={(v) => setRole(v as MemberRow['role'])}
                            aria-labelledby="org-add-member-role-legend"
                        >
                            {(['ORG_READER', 'ORG_ADMIN'] as const).map((opt) => {
                                const id = `org-add-member-role-${opt}`;
                                const checked = role === opt;
                                return (
                                    <ShadedRow
                                        as="label"
                                        key={opt}
                                        htmlFor={id}
                                        interactive
                                        selected={checked}
                                        className="flex items-start gap-compact"
                                    >
                                        <RadioGroupItem
                                            id={id}
                                            value={opt}
                                            className="mt-0.5"
                                            data-testid={id}
                                        />
                                        <div className="min-w-0">
                                            <p className="text-sm font-medium text-content-emphasis">
                                                {roleLabel(opt)}
                                            </p>
                                            <p className="text-xs text-content-muted">
                                                {opt === 'ORG_ADMIN'
                                                    ? t('members.orgAdminDesc')
                                                    : t('members.orgReaderDesc')}
                                            </p>
                                        </div>
                                    </ShadedRow>
                                );
                            })}
                        </RadioGroup>
                    </fieldset>

                    {error && (
                        <p
                            className="text-sm text-content-error"
                            role="alert"
                            data-testid="org-add-member-error"
                        >
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={close}
                        data-testid="org-add-member-cancel"
                    >
                        {t('common.cancel')}
                    </Button>
                    <Button
                        type="submit"
                        form="org-add-member-form"
                        variant="primary"
                        loading={submitting}
                        disabled={submitting}
                        data-testid="org-add-member-submit"
                        text={submitting ? t('members.adding') : t('members.addMember')}
                    />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

// ── Remove member ─────────────────────────────────────────────────────

interface RemoveMemberModalProps {
    orgSlug: string;
    target: MemberRow | null;
    onClose: () => void;
    onSuccess: () => void;
}

/** What stops in the organization's workspaces when this member is removed or demoted. */
const leaverAccessUrl = (orgSlug: string, userId: string, act: 'remove' | 'demote') =>
    `/api/org/${orgSlug}/members/leaver-access?${new URLSearchParams({ userId, act }).toString()}`;

function RemoveMemberModal({
    orgSlug,
    target,
    onClose,
    onSuccess,
}: RemoveMemberModalProps) {
    const t = useTranslations('org');
    const isFirm = useOrgEdition() === 'AUDIT';
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);

    const open = target !== null;

    const close = () => {
        setError(null);
        setSubmitting(false);
        onClose();
    };

    const onConfirm = async () => {
        if (!target) return;
        setSubmitting(true);
        setError(null);
        try {
            const url = `/api/org/${orgSlug}/members?userId=${encodeURIComponent(target.userId)}`;
            const res = await fetch(url, {
                method: 'DELETE',
                credentials: 'same-origin',
            });
            if (!res.ok) {
                setError(await refusalMessage(res, t, 'members.failedRemoveMember'));
                setSubmitting(false);
                return;
            }
            // The modal stays mounted between uses, so a success must clear
            // its own busy state too (#5272): it used to reopen with Remove
            // already disabled and spinning.
            setSubmitting(false);
            onSuccess();
        } catch {
                // A network failure's own message ("Failed to fetch") says
                // nothing a person can act on.
                setError(t('members.unexpectedRemoveMember'));
            setSubmitting(false);
        }
    };

    return (
        <Modal showModal={open} setShowModal={(o) => (o ? null : close())}>
            <Modal.Header title={t('members.removeMemberTitle')} />
            <Modal.Body>
                <div
                    className="space-y-compact text-sm"
                    data-testid="org-remove-member-body"
                >
                    {target && (
                        <>
                            <p className="text-content-default">
                                {t.rich('members.removeMemberBody', {
                                    name: target.user.name ?? target.user.email,
                                    b: (chunks) => (
                                        <span className="font-medium text-content-emphasis">
                                            {chunks}
                                        </span>
                                    ),
                                })}
                            </p>
                            {(isFirm || isOrgAdminTier(target.role)) && (
                                <div
                                    className="flex gap-tight rounded-lg border border-border-warning bg-bg-warning/30 p-3 text-content-warning"
                                    role="alert"
                                >
                                    <AlertTriangle
                                        className="size-4 mt-0.5 flex-shrink-0"
                                        aria-hidden="true"
                                    />
                                    <p>
                                        {t(isFirm ? 'members.firmRemovalWarning' : 'members.orgAdminWarning')}
                                    </p>
                                </div>
                            )}
                            <LeaverAccessNotice urls={[leaverAccessUrl(orgSlug, target.userId, 'remove')]} onChecking={setChecking} />
                            {error && (
                                <p
                                    className="text-content-error"
                                    role="alert"
                                    data-testid="org-remove-member-error"
                                >
                                    {error}
                                </p>
                            )}
                        </>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={close}
                        data-testid="org-remove-member-cancel"
                    >
                        {t('common.cancel')}
                    </Button>
                    <Button
                        type="button"
                        variant="destructive"
                        loading={submitting}
                        disabled={submitting || checking}
                        onClick={onConfirm}
                        data-testid="org-remove-member-confirm"
                        text={submitting ? t('members.removing') : t('common.remove')}
                    />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

// ── Change role ──────────────────────────────────────────────────────

interface ChangeRoleModalProps {
    orgSlug: string;
    /** Only an owner is offered Owner (#4576). */
    viewerIsOwner: boolean;
    target: MemberRow | null;
    onClose: () => void;
    onSuccess: () => void;
}

function ChangeRoleModal({
    orgSlug,
    viewerIsOwner,
    target,
    onClose,
    onSuccess,
}: ChangeRoleModalProps) {
    const t = useTranslations('org');
    const isFirm = useOrgEdition() === 'AUDIT';
    const roleLabel = useOrgRoleLabel();
    // Cache the chosen role independently of the target prop so the
    // radio's controlled state survives re-renders while the modal
    // is open. Defaults to "the OTHER role" so the obvious action
    // is also the one the user came here to do.
    const [chosen, setChosen] = useState<MemberRow['role'] | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [checking, setChecking] = useState(false);

    const open = target !== null;

    // When a new target opens, default the radio to the opposite role
    // (the typical operator intent: open this dialog to flip).
    if (target && chosen === null) {
        setChosen(isOrgAdminTier(target.role) && target.role !== 'ORG_OWNER' ? 'ORG_READER' : 'ORG_ADMIN');
    }

    const close = () => {
        setError(null);
        setSubmitting(false);
        setChosen(null);
        onClose();
    };

    const onConfirm = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!target || !chosen) return;
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(`/api/org/${orgSlug}/members`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ userId: target.userId, role: chosen }),
            });
            if (!res.ok) {
                setError(await refusalMessage(res, t, 'members.failedChangeRole'));
                setSubmitting(false);
                return;
            }
            // Mounted between uses: clear the busy state on success as well
            // (#5272), or the next open's Save is disabled.
            setSubmitting(false);
            onSuccess();
            // Reset cached chosen role so the next open recomputes
            // the default.
            setChosen(null);
        } catch {
                // A network failure's own message ("Failed to fetch") says
                // nothing a person can act on.
                setError(t('members.unexpectedChangeRole'));
            setSubmitting(false);
        }
    };

    const isPromotion = target?.role === 'ORG_READER' && isOrgAdminTier(chosen);
    const isDemotion = isOrgAdminTier(target?.role) && chosen === 'ORG_READER';
    const isNoOp = target !== null && chosen !== null && target.role === chosen;

    return (
        <Modal showModal={open} setShowModal={(o) => (o ? null : close())}>
            <Modal.Header title={t('members.changeMemberRoleTitle')} />
            <Modal.Body>
                <form
                    id="org-change-role-form"
                    onSubmit={onConfirm}
                    noValidate
                    className="space-y-default"
                    data-testid="org-change-role-form"
                >
                    {target && (
                        <p className="text-sm text-content-default">
                            {t.rich('members.changeRoleForName', {
                                name: target.user.name ?? target.user.email,
                                b: (chunks) => (
                                    <span className="font-medium text-content-emphasis">
                                        {chunks}
                                    </span>
                                ),
                            })}
                        </p>
                    )}

                    <fieldset className="space-y-tight">
                        <legend id="org-change-role-legend" className="text-sm font-medium text-content-emphasis">
                            {t('members.newRole')}
                        </legend>
                        <RadioGroup
                            value={chosen ?? ''}
                            onValueChange={(v) => setChosen(v as MemberRow['role'])}
                            aria-labelledby="org-change-role-legend"
                        >
                            {/* Owner is offered only to an owner (#4576): only an
                                owner makes another one, and the server refuses
                                anybody else. */}
                            {(viewerIsOwner
                                ? (['ORG_OWNER', 'ORG_ADMIN', 'ORG_READER'] as const)
                                : (['ORG_ADMIN', 'ORG_READER'] as const)
                            ).map((opt) => {
                                const id = `org-change-role-${opt}`;
                                const checked = chosen === opt;
                                return (
                                    <ShadedRow
                                        as="label"
                                        key={opt}
                                        htmlFor={id}
                                        interactive
                                        selected={checked}
                                        className="flex items-start gap-compact"
                                    >
                                        <RadioGroupItem
                                            id={id}
                                            value={opt}
                                            className="mt-0.5"
                                            data-testid={id}
                                        />
                                        <div className="min-w-0">
                                            <p className="text-sm font-medium text-content-emphasis">
                                                {roleLabel(opt)}
                                            </p>
                                            <p className="text-xs text-content-muted">
                                                {opt === 'ORG_OWNER'
                                                    ? t('members.orgOwnerDesc')
                                                    : opt === 'ORG_ADMIN'
                                                      ? t('members.orgAdminDesc')
                                                      : t('members.orgReaderDesc')}
                                            </p>
                                        </div>
                                    </ShadedRow>
                                );
                            })}
                        </RadioGroup>
                    </fieldset>

                    {/*
                      Provisioning side-effect callouts — make the
                      cross-tenant fan-out / fan-in effects of the
                      role change visible BEFORE the user commits.
                      The atomic role-change usecase does the full
                      provisioning in one transaction; the operator
                      should know that's what's about to happen.
                    */}
                    {isPromotion && (
                        <div
                            className="flex gap-tight rounded-lg border border-border-info bg-bg-info/30 p-3 text-content-info text-xs"
                            role="status"
                            data-testid="org-change-role-promotion-callout"
                        >
                            <Shield className="size-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                            <p>
                                {t('members.promotionCallout')}
                            </p>
                        </div>
                    )}
                    {isDemotion && (
                        <div
                            className="flex gap-tight rounded-lg border border-border-warning bg-bg-warning/30 p-3 text-content-warning text-xs"
                            role="status"
                            data-testid="org-change-role-demotion-callout"
                        >
                            <AlertTriangle className="size-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                            <p>
                                {t(isFirm ? 'members.firmDemotionCallout' : 'members.demotionCallout')}
                            </p>
                        </div>
                    )}

                    {target && isDemotion && (
                        <LeaverAccessNotice urls={[leaverAccessUrl(orgSlug, target.userId, 'demote')]} onChecking={setChecking} />
                    )}

                    {error && (
                        <p
                            className="text-sm text-content-error"
                            role="alert"
                            data-testid="org-change-role-error"
                        >
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={close}
                        data-testid="org-change-role-cancel"
                    >
                        {t('common.cancel')}
                    </Button>
                    <Button
                        type="submit"
                        form="org-change-role-form"
                        variant="primary"
                        loading={submitting}
                        disabled={submitting || checking || isNoOp || chosen === null}
                        data-testid="org-change-role-submit"
                        text={submitting ? t('members.saving') : t('members.saveRole')}
                    />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

// ── Invite member (Epic D) ────────────────────────────────────────────

interface InviteMemberModalProps {
    orgSlug: string;
    open: boolean;
    onClose: () => void;
    onSuccess: () => void;
}

function InviteMemberModal({ orgSlug, open, onClose, onSuccess }: InviteMemberModalProps) {
    const t = useTranslations('org');
    const roleLabel = useOrgRoleLabel();
    const [email, setEmail] = useState('');
    const [role, setRole] = useState<MemberRow['role']>('ORG_READER');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
    const [emailSent, setEmailSent] = useState(false);
    const [issuedEmail, setIssuedEmail] = useState('');

    const reset = () => {
        setEmail('');
        setRole('ORG_READER');
        setError(null);
        setSubmitting(false);
        setIssuedUrl(null);
        setEmailSent(false);
        setIssuedEmail('');
    };

    const close = () => {
        reset();
        onClose();
    };

    const onSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = email.trim().toLowerCase();
        if (!EMAIL_RE.test(trimmed)) {
            setError(t('members.invalidEmail'));
            return;
        }
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(`/api/org/${orgSlug}/invites`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'same-origin',
                body: JSON.stringify({ email: trimmed, role }),
            });
            if (!res.ok) {
                setError(await refusalMessage(res, t, 'members.failedCreateInvite'));
                setSubmitting(false);
                return;
            }
            const body = (await res.json()) as {
                url?: string;
                emailSent?: boolean;
                invite?: { email?: string };
            };
            // The recipient is emailed the acceptance link directly
            // (emailSent). The URL is still surfaced as a copy-paste
            // fallback — useful if email delivery is unconfigured or the
            // admin wants to share it out-of-band too.
            const origin =
                typeof window !== 'undefined' ? window.location.origin : '';
            setIssuedUrl(body.url ? origin + body.url : null);
            setEmailSent(body.emailSent === true);
            setIssuedEmail(body.invite?.email ?? trimmed);
            setSubmitting(false);
        } catch {
                // A network failure's own message ("Failed to fetch") says
                // nothing a person can act on.
                setError(t('members.unexpectedCreateInvite'));
            setSubmitting(false);
        }
    };

    const issued = issuedUrl !== null;

    return (
        <Modal showModal={open} setShowModal={(o) => (o ? null : close())}>
            <Modal.Header
                title={
                    issued
                        ? emailSent
                            ? t('members.invitationSent')
                            : t('members.inviteCreated')
                        : t('members.inviteByEmail')
                }
            />
            <Modal.Body>
                {issued ? (
                    <div className="space-y-compact text-sm" data-testid="org-invite-issued">
                        {emailSent ? (
                            <p className="text-content-default" data-testid="org-invite-emailed">
                                {t.rich('members.inviteEmailedTo', {
                                    email: issuedEmail,
                                    b: (chunks) => (
                                        <span className="font-medium text-content-emphasis">
                                            {chunks}
                                        </span>
                                    ),
                                })}
                            </p>
                        ) : (
                            <p className="text-content-default">
                                {t.rich('members.inviteCreatedNotSent', {
                                    email: issuedEmail,
                                    b: (chunks) => (
                                        <span className="font-medium text-content-emphasis">
                                            {chunks}
                                        </span>
                                    ),
                                })}
                            </p>
                        )}
                        <p className="text-xs text-content-muted">
                            {emailSent
                                ? t('members.copyLinkAlso')
                                : t('members.copyLinkBelow')}
                        </p>
                        <div className="rounded-lg border border-border-subtle bg-bg-subtle p-3 break-all font-mono text-xs">
                            {issuedUrl}
                        </div>
                        <p className="text-xs text-content-muted">
                            {t('members.bookmarkTip')}
                        </p>
                    </div>
                ) : (
                    <form
                        id="org-invite-member-form"
                        onSubmit={onSubmit}
                        noValidate
                        className="space-y-default"
                        data-testid="org-invite-member-form"
                    >
                        <FormField
                            label={t('members.emailLabel')}
                            description={t('members.inviteEmailDesc')}
                            required
                        >
                            <Input
                                name="email"
                                type="email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                autoComplete="off"
                                autoFocus
                                placeholder="alice@example.com"
                                data-testid="org-invite-member-email"
                            />
                        </FormField>

                        <fieldset className="space-y-tight" data-testid="org-invite-member-role-group">
                            <legend id="org-invite-member-role-legend" className="text-sm font-medium text-content-emphasis">
                                {t('members.roleLegend')}
                            </legend>
                            <RadioGroup
                                value={role}
                                onValueChange={(v) => setRole(v as MemberRow['role'])}
                                aria-labelledby="org-invite-member-role-legend"
                            >
                                {(['ORG_READER', 'ORG_ADMIN'] as const).map((opt) => {
                                    const id = `org-invite-member-role-${opt}`;
                                    const checked = role === opt;
                                    return (
                                        <ShadedRow
                                            as="label"
                                            key={opt}
                                            htmlFor={id}
                                            interactive
                                            selected={checked}
                                            className="flex items-start gap-compact"
                                        >
                                            <RadioGroupItem
                                                id={id}
                                                value={opt}
                                                className="mt-0.5"
                                                data-testid={id}
                                            />
                                            <div className="min-w-0">
                                                <p className="text-sm font-medium text-content-emphasis">
                                                    {roleLabel(opt)}
                                                </p>
                                                <p className="text-xs text-content-muted">
                                                    {opt === 'ORG_ADMIN'
                                                        ? t('members.orgAdminDescInvite')
                                                        : t('members.orgReaderDesc')}
                                                </p>
                                            </div>
                                        </ShadedRow>
                                    );
                                })}
                            </RadioGroup>
                        </fieldset>

                        {error && (
                            <p
                                className="text-sm text-content-error"
                                role="alert"
                                data-testid="org-invite-member-error"
                            >
                                {error}
                            </p>
                        )}
                    </form>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    {issued ? (
                        <Button
                            type="button"
                            variant="primary"
                            onClick={() => {
                                // Clear the issued link before closing (#5272):
                                // the modal stays mounted, and the next Invite
                                // opened on this one's result.
                                reset();
                                onSuccess();
                            }}
                            data-testid="org-invite-issued-done"
                            text={t('dashboard.done')}
                        />
                    ) : (
                        <>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={close}
                                data-testid="org-invite-member-cancel"
                            >
                                {t('common.cancel')}
                            </Button>
                            <Button
                                type="submit"
                                form="org-invite-member-form"
                                variant="primary"
                                loading={submitting}
                                disabled={submitting}
                                data-testid="org-invite-member-submit"
                                text={submitting ? t('members.creating') : t('members.sendInvite')}
                            />
                        </>
                    )}
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

// ── Pending invites section ───────────────────────────────────────────

interface PendingInvitesSectionProps {
    orgSlug: string;
    invites: PendingInviteRow[];
    onMutate: () => void;
}

function PendingInvitesSection({ orgSlug, invites, onMutate }: PendingInvitesSectionProps) {
    const t = useTranslations('org');
    const roleLabel = useOrgRoleLabel();
    const [revokingId, setRevokingId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    // Revoking asks first (#4848): the link stops working at once, and there
    // is no undo, only a fresh invitation.
    const [confirmRevoke, setConfirmRevoke] = useState<PendingInviteRow | null>(null);

    const revoke = useCallback(
        async (inviteId: string) => {
            setRevokingId(inviteId);
            setError(null);
            try {
                const res = await fetch(
                    `/api/org/${orgSlug}/invites/${inviteId}`,
                    { method: 'DELETE', credentials: 'same-origin' },
                );
                if (!res.ok) {
                    setError(await refusalMessage(res, t, 'members.failedRevokeInvite'));
                    setRevokingId(null);
                    return;
                }
                onMutate();
            } catch {
                // A network failure's own message ("Failed to fetch") says
                // nothing a person can act on.
                setError(t('members.unexpectedRevokeInvite'));
                setRevokingId(null);
            }
        },
        [orgSlug, onMutate, t],
    );

    const inviteColumns = useMemo(
        () =>
            createColumns<PendingInviteRow>([
                {
                    id: 'email',
                    header: t('members.colEmail'),
                    cell: ({ row }) => (
                        <span className="text-sm text-content-default">
                            {row.original.email}
                        </span>
                    ),
                },
                {
                    id: 'role',
                    header: t('members.colRole'),
                    cell: ({ row }) => (
                        <StatusBadge variant={ROLE_VARIANT[row.original.role]}>
                            {roleLabel(row.original.role)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'invitedBy',
                    header: t('members.colInvitedBy'),
                    cell: ({ row }) => (
                        <span className="text-xs text-content-muted">
                            {row.original.invitedBy?.name ??
                                row.original.invitedBy?.email ??
                                '—'}
                        </span>
                    ),
                },
                {
                    id: 'expiresAt',
                    header: t('members.colExpires'),
                    cell: ({ row }) => (
                        <span className="text-xs text-content-subtle tabular-nums">
                            {formatDate(row.original.expiresAt)}
                        </span>
                    ),
                },
                {
                    id: 'actions',
                    header: '',
                    cell: ({ row }) => (
                        <div className="flex justify-end">
                            <Tooltip content={t('members.revokeInviteFor', { email: row.original.email })}>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="text-content-error"
                                    disabled={revokingId === row.original.id}
                                    onClick={() => setConfirmRevoke(row.original)}
                                    data-testid={`org-invite-revoke-${row.original.id}`}
                                >
                                    <X className="size-3.5" aria-hidden="true" />
                                    {revokingId === row.original.id ? t('members.revoking') : t('members.revoke')}
                                </Button>
                            </Tooltip>
                        </div>
                    ),
                },
            ]),
        [revokingId, t, roleLabel],
    );

    return (
        <div className="mt-8" data-testid="org-pending-invites-section">
            <Heading level={2} className="mb-2">
                {t('members.pendingInvitations')}
                <span className="ml-2 text-sm font-normal text-content-muted">
                    ({invites.length})
                </span>
            </Heading>
            {error && (
                <p
                    className="text-sm text-content-error mb-2"
                    role="alert"
                    data-testid="org-pending-invites-error"
                >
                    {error}
                </p>
            )}
            <DataTable<PendingInviteRow>
                data={invites}
                columns={inviteColumns}
                getRowId={(r) => r.id}
                resourceName={(plural) => (plural ? t('members.resourceInvitations') : t('members.resourceInvitation'))}
                data-testid="org-pending-invites-table"
            />
            <ConfirmDialog
                showModal={confirmRevoke !== null}
                setShowModal={(open) => {
                    if (!open) setConfirmRevoke(null);
                }}
                tone="danger"
                title={t('members.revokeInviteTitle')}
                description={confirmRevoke ? t('members.revokeInviteBody', { email: confirmRevoke.email }) : undefined}
                confirmLabel={t('members.revokeInviteConfirm')}
                onConfirm={async () => {
                    if (confirmRevoke) await revoke(confirmRevoke.id);
                }}
                onCancel={() => setConfirmRevoke(null)}
            />
        </div>
    );
}
