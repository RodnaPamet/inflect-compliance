'use client';

/**
 * Client people (Infleqt Audit 2c, #6233): the people at the audited company,
 * on a client workspace's Members page (owner decision 48).
 *
 * A partner or manager invites a person with a level and changes a Client's
 * level in place (owner decision 49). The invitation email is written in the
 * inviter's language (decision 50); the server reads it from the request.
 * The server decides every refusal, including somebody who belongs to the
 * workspace in another role (decision 51); this section shows its reason.
 *
 * A Client always owes an MFA code (2d), so a lost authenticator is reset here
 * by a partner or manager (owner decision 53), through the Members page's own
 * route: the person enrols again at their next sign-in and is emailed.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { UserPlus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { CopyText } from '@/components/ui/copy-text';
import { DataTable, createColumns } from '@/components/ui/table';
import { FormField } from '@/components/ui/form-field';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiRefusalMessage } from '@/lib/api-error';
import { CLIENT_LEVELS, type ClientLevel } from '@/lib/client/scope-rules';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

interface ClientPerson {
    membershipId: string;
    userId: string;
    name: string | null;
    email: string | null;
    level: ClientLevel | null;
    status: string;
}

interface ClientInvite {
    inviteId: string;
    email: string;
    level: ClientLevel | null;
    expiresAt: string;
}

async function refusalOf(res: Response, fallback: string): Promise<string> {
    if (res.status >= 500) return fallback;
    const body: unknown = await res.json().catch(() => null);
    return apiRefusalMessage(body, fallback);
}

export function ClientPeopleSection() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const [people, setPeople] = useState<ClientPerson[]>([]);
    const [invites, setInvites] = useState<ClientInvite[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
    const [inviting, setInviting] = useState(false);
    const [changing, setChanging] = useState<string | null>(null);
    const [resettingMfa, setResettingMfa] = useState<ClientPerson | null>(null);

    const levelLabel = useCallback((level: ClientLevel | null) => (level ? t(`clientPeople.level.${level}`) : '—'), [t]);
    const levelOptions: ComboboxOption[] = useMemo(
        () => CLIENT_LEVELS.map((l) => ({ value: l, label: t(`clientPeople.level.${l}`) })),
        [t],
    );

    const load = useCallback(async () => {
        try {
            const res = await fetch(apiUrl('/admin/client-people'));
            if (!res.ok) {
                setLoadError(await refusalOf(res, t('clientPeople.loadFailed')));
                return;
            }
            const body = (await res.json().catch(() => null)) as {
                people?: ClientPerson[];
                invites?: ClientInvite[];
            } | null;
            setPeople(Array.isArray(body?.people) ? body.people : []);
            setInvites(Array.isArray(body?.invites) ? body.invites : []);
            setLoadError(null);
        } catch {
            setLoadError(t('clientPeople.loadFailed'));
        }
    }, [apiUrl, t]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch-on-mount, as the members page does
        void load();
    }, [load]);

    const changeLevel = useCallback(
        async (person: ClientPerson, level: ClientLevel) => {
            if (level === person.level) return;
            setChanging(person.membershipId);
            setNotice(null);
            try {
                const res = await fetch(apiUrl(`/admin/client-people/${person.membershipId}`), {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ level }),
                });
                if (!res.ok) {
                    setNotice({ tone: 'error', text: await refusalOf(res, t('clientPeople.levelFailed')) });
                    return;
                }
                setNotice({
                    tone: 'success',
                    text: t('clientPeople.levelChanged', { name: person.name || person.email || '', level: levelLabel(level) }),
                });
                await load();
            } catch {
                setNotice({ tone: 'error', text: t('clientPeople.levelFailed') });
            } finally {
                setChanging(null);
            }
        },
        [apiUrl, levelLabel, load, t],
    );

    const resetMfa = useCallback(
        async (person: ClientPerson) => {
            setNotice(null);
            const email = person.email ?? '';
            try {
                const res = await fetch(apiUrl('/security/mfa/enroll'), {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ targetUserId: person.userId }),
                });
                if (res.status === 404) {
                    setNotice({ tone: 'success', text: t('members.mfaResetNothing', { email }) });
                    return;
                }
                if (!res.ok) {
                    setNotice({ tone: 'error', text: await refusalOf(res, t('members.mfaResetFailed')) });
                    return;
                }
                setNotice({ tone: 'success', text: t('members.mfaResetToast', { email }) });
            } catch {
                setNotice({ tone: 'error', text: t('members.mfaResetFailed') });
            }
        },
        [apiUrl, t],
    );

    const peopleColumns = useMemo(
        () =>
            createColumns<ClientPerson>([
                {
                    id: 'person',
                    header: t('clientPeople.columns.person'),
                    cell: ({ row }) => (
                        <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-content-emphasis">{row.original.name || row.original.email}</p>
                            {row.original.name && <p className="truncate text-xs text-content-muted">{row.original.email}</p>}
                        </div>
                    ),
                },
                {
                    id: 'level',
                    header: t('clientPeople.columns.level'),
                    cell: ({ row }) => (
                        <div className="w-44" data-testid={`client-level-${row.original.membershipId}`}>
                            <Combobox
                                hideSearch
                                options={levelOptions}
                                selected={levelOptions.find((o) => o.value === row.original.level) ?? null}
                                setSelected={(opt) => {
                                    if (opt) void changeLevel(row.original, opt.value as ClientLevel);
                                }}
                                disabled={changing === row.original.membershipId}
                                matchTriggerWidth
                                id={`client-level-trigger-${row.original.membershipId}`}
                                buttonProps={{ 'aria-label': t('clientPeople.columns.level') }}
                            />
                        </div>
                    ),
                },
                {
                    id: 'status',
                    header: t('clientPeople.columns.status'),
                    cell: ({ row }) => (
                        <StatusBadge variant={row.original.status === 'ACTIVE' ? 'success' : 'neutral'}>
                            {row.original.status === 'ACTIVE' ? t('clientPeople.status.active') : t('clientPeople.status.inactive')}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'actions',
                    header: '',
                    cell: ({ row }) => (
                        <Button
                            variant="ghost"
                            size="sm"
                            id={`client-reset-mfa-${row.original.membershipId}`}
                            onClick={() => setResettingMfa(row.original)}
                        >
                            {t('members.resetMfa')}
                        </Button>
                    ),
                },
            ]),
        [changeLevel, changing, levelOptions, t],
    );

    const inviteColumns = useMemo(
        () =>
            createColumns<ClientInvite>([
                { id: 'email', header: t('clientPeople.columns.email'), cell: ({ row }) => row.original.email },
                { id: 'level', header: t('clientPeople.columns.level'), cell: ({ row }) => levelLabel(row.original.level) },
                {
                    id: 'expires',
                    header: t('clientPeople.columns.expires'),
                    cell: ({ row }) => formatDate(row.original.expiresAt),
                },
            ]),
        [levelLabel, t],
    );

    return (
        <section className="space-y-default" aria-labelledby="client-people-heading" data-testid="client-people-section">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <div className="min-w-0">
                    <Heading level={2} id="client-people-heading">
                        {t('clientPeople.title')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('clientPeople.description')}</p>
                </div>
                <Button variant="secondary" icon={<UserPlus />} onClick={() => setInviting(true)} id="client-people-invite">
                    {t('clientPeople.inviteButton')}
                </Button>
            </div>

            {loadError && (
                <InlineNotice variant="error" icon={null}>
                    {loadError}
                </InlineNotice>
            )}
            {notice && (
                <InlineNotice variant={notice.tone} icon={null}>
                    <span data-testid="client-people-notice">{notice.text}</span>
                </InlineNotice>
            )}

            <DataTable
                data={people}
                columns={peopleColumns}
                getRowId={(p) => p.membershipId}
                emptyState={t('clientPeople.empty')}
                resourceName={(plural) => (plural ? t('clientPeople.resourcePlural') : t('clientPeople.resource'))}
                data-testid="client-people-table"
            />

            {invites.length > 0 && (
                <div className="space-y-compact">
                    <Heading level={3}>{t('clientPeople.pendingTitle')}</Heading>
                    <DataTable
                        data={invites}
                        columns={inviteColumns}
                        getRowId={(i) => i.inviteId}
                        emptyState={t('clientPeople.empty')}
                        resourceName={(plural) => (plural ? t('clientPeople.inviteResourcePlural') : t('clientPeople.inviteResource'))}
                        data-testid="client-invites-table"
                    />
                </div>
            )}

            <ConfirmDialog
                showModal={resettingMfa !== null}
                setShowModal={(open) => {
                    if (!open) setResettingMfa(null);
                }}
                tone="warning"
                title={t('clientPeople.resetMfaTitle')}
                description={resettingMfa ? t('members.resetMfaBody', { email: resettingMfa.email ?? '' }) : undefined}
                confirmLabel={t('members.resetMfa')}
                onConfirm={async () => {
                    const person = resettingMfa;
                    setResettingMfa(null);
                    if (person) await resetMfa(person);
                }}
                onCancel={() => setResettingMfa(null)}
            />

            {inviting && (
                <InviteClientModal
                    onClose={() => setInviting(false)}
                    onInvited={() => void load()}
                    levelLabel={levelLabel}
                />
            )}
        </section>
    );
}

function InviteClientModal({
    onClose,
    onInvited,
    levelLabel,
}: {
    onClose: () => void;
    onInvited: () => void;
    levelLabel: (level: ClientLevel) => string;
}) {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    const [email, setEmail] = useState('');
    const [level, setLevel] = useState<ClientLevel>('CONTRIBUTOR');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [sent, setSent] = useState<{ url: string; emailSent: boolean } | null>(null);

    async function submit() {
        if (!email.trim()) return;
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/admin/client-people'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: email.trim(), level }),
            });
            if (!res.ok) {
                setError(await refusalOf(res, t('clientPeople.invite.failed')));
                return;
            }
            const body = (await res.json()) as { url: string; emailSent: boolean };
            setSent(body);
            onInvited();
        } catch {
            setError(t('clientPeople.invite.failed'));
        } finally {
            setSaving(false);
        }
    }

    const absoluteUrl = sent ? new URL(sent.url, window.location.origin).toString() : '';

    return (
        <Modal showModal setShowModal={(v) => { if (!v && !saving) onClose(); }} size="md" preventDefaultClose={saving}>
            <Modal.Header title={t('clientPeople.invite.title')} description={t('clientPeople.invite.description')} />
            <Modal.Body>
                {sent ? (
                    <div className="space-y-default" data-testid="client-invite-sent">
                        <InlineNotice variant={sent.emailSent ? 'success' : 'warning'}>
                            {sent.emailSent ? t('clientPeople.invite.emailed') : t('clientPeople.invite.notEmailed')}
                        </InlineNotice>
                        <FormField label={t('clientPeople.invite.link')}>
                            <CopyText value={absoluteUrl} truncate label={t('clientPeople.invite.copyLink')}>
                                <span id="client-invite-link">{absoluteUrl}</span>
                            </CopyText>
                        </FormField>
                    </div>
                ) : (
                    <div className="space-y-default">
                        {error && (
                            <InlineNotice variant="error" icon={null}>
                                <span data-testid="client-invite-error">{error}</span>
                            </InlineNotice>
                        )}
                        <FormField label={t('clientPeople.invite.email')} required>
                            <Input
                                id="client-invite-email"
                                type="email"
                                autoComplete="off"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className="w-full"
                            />
                        </FormField>
                        <div className="space-y-tight">
                            <p id="client-invite-level-legend" className="text-sm font-medium text-content-emphasis">
                                {t('clientPeople.invite.level')}
                            </p>
                            <RadioGroup
                                value={level}
                                onValueChange={(v) => setLevel(v as ClientLevel)}
                                aria-labelledby="client-invite-level-legend"
                            >
                                {CLIENT_LEVELS.map((opt) => {
                                    const id = `client-invite-level-${opt}`;
                                    return (
                                        <ShadedRow
                                            as="label"
                                            key={opt}
                                            htmlFor={id}
                                            interactive
                                            selected={level === opt}
                                            className="flex items-start gap-compact"
                                        >
                                            <RadioGroupItem id={id} value={opt} className="mt-0.5" />
                                            <div className="min-w-0">
                                                <p className="text-sm font-medium text-content-emphasis">{levelLabel(opt)}</p>
                                                <p className="text-xs text-content-muted">{t(`clientPeople.levelHint.${opt}`)}</p>
                                            </div>
                                        </ShadedRow>
                                    );
                                })}
                            </RadioGroup>
                        </div>
                    </div>
                )}
            </Modal.Body>
            <Modal.Footer>
                {sent ? (
                    <Button type="button" variant="secondary" onClick={onClose} id="client-invite-done">
                        {t('clientPeople.invite.done')}
                    </Button>
                ) : (
                    <>
                        <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
                            {t('clientPeople.invite.cancel')}
                        </Button>
                        <Button
                            type="button"
                            variant="primary"
                            onClick={() => void submit()}
                            disabled={saving || !email.trim()}
                            loading={saving}
                            id="client-invite-submit"
                        >
                            {t('clientPeople.invite.submit')}
                        </Button>
                    </>
                )}
            </Modal.Footer>
        </Modal>
    );
}
