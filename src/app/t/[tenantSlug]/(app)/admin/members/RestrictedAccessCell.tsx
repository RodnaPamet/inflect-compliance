'use client';

/**
 * A member's access to payroll, bank and treasury data, on the Members page
 * (Inflect Business P02.1c; U20, owner decision 2026-12-13).
 *
 * No role carries these keys, OWNER and ADMIN included; an OWNER grants them
 * to a membership, and every change writes an audit row
 * (`setMembershipRestrictedAccess`). The page renders this column only while
 * the workspace holds ERP, whose keys these are. Everybody who reads the page
 * sees who holds what; only an OWNER (the key AND the built-in role, as the
 * usecase asks) is offered the change. The server refuses everybody else
 * again.
 *
 * The cell shows the summary and the Change button; the dialog is the page's,
 * one for the whole table, because a re-derived column remounts its cells and
 * a dialog held in one would close under the person editing it.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Modal } from '@/components/ui/modal';
import { apiErrorMessage } from '@/lib/api-error';
import { RESTRICTED_PERMISSION_KEYS, type RestrictedPermissionKey } from '@/lib/permissions';

/** The label key of a restricted key, under `admin.roles.actions`. */
function actionOf(key: RestrictedPermissionKey): string {
    return key.slice(key.indexOf('.') + 1);
}

type RestrictedAccessMember = { id: string; user: { email: string }; restrictedAccess?: readonly string[] };

function heldKeys(member: RestrictedAccessMember): RestrictedPermissionKey[] {
    return RESTRICTED_PERMISSION_KEYS.filter((k) => member.restrictedAccess?.includes(k) === true);
}

/** The column's cell: what the member holds, and Change for an owner. */
export function RestrictedAccessCell({
    member,
    canEdit,
    onEdit,
}: {
    member: RestrictedAccessMember;
    canEdit: boolean;
    onEdit: () => void;
}) {
    const t = useTranslations('admin');
    const held = heldKeys(member);
    const summary =
        held.length === 0 ? (
            <span className="text-xs text-content-muted">{t('members.restrictedAccess.none')}</span>
        ) : (
            <span className="text-xs text-content-default">
                {held.map((k) => t(`roles.actions.${actionOf(k)}`)).join(', ')}
            </span>
        );

    if (!canEdit) return <span id={`restricted-access-${member.id}`}>{summary}</span>;
    return (
        <div className="flex flex-wrap items-center gap-compact" id={`restricted-access-${member.id}`}>
            {summary}
            <Button variant="secondary" size="xs" id={`restricted-access-edit-${member.id}`} onClick={onEdit}>
                {t('members.restrictedAccess.change')}
            </Button>
        </div>
    );
}

/**
 * The page's one dialog. Open while `member` is set; Save PUTs exactly
 * `{ keys }`, in the catalogue's order.
 */
export function RestrictedAccessDialog({
    member,
    apiUrl,
    onClose,
    onSaved,
}: {
    member: RestrictedAccessMember | null;
    apiUrl: (path: string) => string;
    onClose: () => void;
    onSaved: (memberId: string, next: RestrictedPermissionKey[]) => void;
}) {
    const t = useTranslations('admin');
    const [draft, setDraft] = useState<RestrictedPermissionKey[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [openedFor, setOpenedFor] = useState<string | null>(null);

    // A new member resets the draft to what that member holds. Set during
    // render rather than in an effect, so the first paint already shows it.
    const memberId = member?.id ?? null;
    if (memberId !== openedFor) {
        setOpenedFor(memberId);
        setDraft(member ? heldKeys(member) : []);
        setError(null);
    }

    async function save() {
        if (!member) return;
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(apiUrl(`/admin/members/${member.id}/restricted-access`), {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ keys: draft }),
            });
            const body = await res.json().catch(() => null);
            if (!res.ok) {
                setError(apiErrorMessage(body, t('members.restrictedAccess.failed')));
                return;
            }
            const saved = (body as { restrictedAccess?: RestrictedPermissionKey[] } | null)?.restrictedAccess;
            onSaved(member.id, saved ?? draft);
        } catch {
            setError(t('members.restrictedAccess.failed'));
        } finally {
            setSaving(false);
        }
    }

    const title = member ? t('members.restrictedAccess.title', { email: member.user.email }) : '';
    return (
        <Modal
            showModal={member !== null}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={t('members.restrictedAccess.description')}
        >
            <Modal.Header title={title} description={t('members.restrictedAccess.description')} />
            <Modal.Body>
                <div role="group" aria-label={t('members.restrictedAccess.column')} className="space-y-tight">
                    {member &&
                        RESTRICTED_PERMISSION_KEYS.map((k) => (
                            <label key={k} className="flex items-center gap-compact text-sm">
                                <Checkbox
                                    id={`restricted-access-${member.id}-${actionOf(k)}`}
                                    size="sm"
                                    checked={draft.includes(k)}
                                    onCheckedChange={(v) =>
                                        setDraft((d) =>
                                            RESTRICTED_PERMISSION_KEYS.filter((x) => (x === k ? v === true : d.includes(x))),
                                        )
                                    }
                                />
                                {t(`roles.actions.${actionOf(k)}`)}
                            </label>
                        ))}
                    {error && (
                        <p className="text-sm text-content-error" role="alert">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('members.cancel')}
                    </Button>
                    <Button
                        variant="secondary"
                        onClick={() => void save()}
                        disabled={saving || member === null}
                        loading={saving}
                        id={member ? `restricted-access-save-${member.id}` : undefined}
                    >
                        {t('members.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
