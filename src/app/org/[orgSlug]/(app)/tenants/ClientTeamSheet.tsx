'use client';

/**
 * A client's team (Infleqt Audit 1b): the firm's staff assigned to the
 * client, and the staff who could be. A partner or manager (the firm's
 * Owners and Admins, `canManageMembers`) adds a staff member, who becomes an
 * Auditor in the client's workspace, or takes one off. Taking one off
 * removes their access to the client as soon as the undo window closes. When
 * that stops keys or links they made there, or leaves some behind, a dialog
 * says so first; nearly always there are none, and nothing is asked.
 *
 * Loaded on demand from the Clients table, so the Combobox and the sheet sit
 * in no page's First Load JS.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { UserMinus } from 'lucide-react';
import { Sheet } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { LeaverAccessNotice } from '@/components/members/LeaverAccessNotice';
import { useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { apiDelete, apiGet, apiPost } from '@/lib/api-client';
import { extractMutationError } from '@/lib/mutations';
import type { LeaverAccessPreview } from '@/lib/leaver-access/kinds';
import type { ClientTeam, FirmStaffMember } from '@/app-layer/usecases/firm-client-team';

interface Props {
    orgSlug: string;
    tenantId: string;
    clientName: string;
    onClose: () => void;
}

function displayName(person: FirmStaffMember): string {
    return person.name?.trim() || person.email;
}

function byDisplayName(a: FirmStaffMember, b: FirmStaffMember): number {
    return displayName(a).localeCompare(displayName(b));
}

/** Where a person's removal from the client is sent; an open undo toast is found by it. */
const removalUrl = (base: string, person: FirmStaffMember) => `${base}?userId=${encodeURIComponent(person.userId)}`;

/** Move a person between the two lists, whichever way. */
function moved(team: ClientTeam, person: FirmStaffMember, to: 'assigned' | 'available'): ClientTeam {
    const from = to === 'assigned' ? 'available' : 'assigned';
    const target = team[to].some((p) => p.userId === person.userId) ? team[to] : [...team[to], person].sort(byDisplayName);
    return { ...team, [to]: target, [from]: team[from].filter((p) => p.userId !== person.userId) };
}

export default function ClientTeamSheet({ orgSlug, tenantId, clientName, onClose }: Props) {
    const t = useTranslations('org');
    const base = `/api/org/${orgSlug}/tenants/${tenantId}/team`;
    const [team, setTeam] = useState<ClientTeam | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pick, setPick] = useState<string | null>(null);
    const [assigning, setAssigning] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        apiGet<ClientTeam>(base, undefined, { signal: controller.signal })
            .then(setTeam)
            .catch((err) => {
                if (controller.signal.aborted) return;
                setLoadError(extractMutationError(err, t('clientTeam.loadFailed')));
            });
        return () => controller.abort();
    }, [base, t]);

    const options: ComboboxOption[] = useMemo(
        () =>
            (team?.available ?? []).map((p) => ({
                value: p.userId,
                label: displayName(p),
                // A named person is found by their address too.
                ...(p.name ? { keywords: [p.email] } : {}),
            })),
        [team],
    );

    const handleAssign = useCallback(async () => {
        const person = team?.available.find((p) => p.userId === pick);
        if (!person) return;
        setError(null);
        setAssigning(true);
        try {
            // Put back while the undo toast is open: they never left, and the removal is not sent.
            if (!takeBackRemoval(removalUrl(base, person))) await apiPost(base, { userId: person.userId });
            setTeam((prev) => (prev ? moved(prev, person, 'assigned') : prev));
            setPick(null);
        } catch (err) {
            setError(extractMutationError(err, t('clientTeam.assignFailed')));
        } finally {
            setAssigning(false);
        }
    }, [base, pick, team, t]);

    const triggerUndoToast = useToastWithUndo();
    const handleRemove = useCallback((person: FirmStaffMember) => {
        setError(null);
        setTeam((prev) => (prev ? moved(prev, person, 'available') : prev));
        const restore = () => setTeam((prev) => (prev ? moved(prev, person, 'assigned') : prev));
        triggerUndoToast({
            action: () => apiDelete(removalUrl(base, person)),
            subject: removalUrl(base, person),
            undoAction: restore,
            message: t('clientTeam.removed', { name: displayName(person), client: clientName }),
            undoMessage: t('clientTeam.undo'),
            onError: (err) => {
                restore();
                setError(extractMutationError(err, t('clientTeam.removeFailed')));
            },
        });
    }, [base, clientName, triggerUndoToast, t]);

    // Whom a removal is being asked about, and in whose dialog it is confirmed.
    const [looking, setLooking] = useState<string | null>(null);
    const [confirming, setConfirming] = useState<FirmStaffMember | null>(null);
    const [checking, setChecking] = useState(false);
    const previewUrl = (person: FirmStaffMember) =>
        `/api/org/${orgSlug}/members/leaver-access?${new URLSearchParams({ act: 'unassign', userId: person.userId, tenantId }).toString()}`;
    const askToRemove = async (person: FirmStaffMember) => {
        setLooking(person.userId);
        const leavesNothing = await apiGet<LeaverAccessPreview>(previewUrl(person))
            .then(({ stops, staying }) => stops.length + staying.length === 0)
            .catch(() => false);
        setLooking(null);
        if (leavesNothing) handleRemove(person);
        else setConfirming(person);
    };

    return (
        <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
            <Sheet.Header title={t('clientTeam.title', { client: clientName })} description={t('clientTeam.description')} />
            <Sheet.Body>
                <div className="space-y-section" data-testid="client-team-sheet">
                    {loadError && <InlineNotice variant="error">{loadError}</InlineNotice>}
                    {error && <InlineNotice variant="error">{error}</InlineNotice>}
                    {!team && !loadError && <p className="text-content-muted">{t('clientTeam.loading')}</p>}
                    {team && (
                        <>
                            <section className="space-y-default" aria-labelledby="client-team-assigned-heading">
                                <Heading level={3} id="client-team-assigned-heading">
                                    {t('clientTeam.assignedHeading')}
                                </Heading>
                                {team.assigned.length === 0 ? (
                                    <p className="text-content-muted" data-testid="client-team-none">
                                        {t('clientTeam.none')}
                                    </p>
                                ) : (
                                    <ul className="divide-y divide-border-subtle" data-testid="client-team-assigned">
                                        {team.assigned.map((person) => (
                                            <li key={person.userId} className="flex flex-wrap items-center justify-between gap-tight py-2">
                                                <div className="min-w-0">
                                                    <p className="truncate text-content-emphasis">{displayName(person)}</p>
                                                    {person.name && <p className="truncate text-xs text-content-muted">{person.email}</p>}
                                                </div>
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    icon={<UserMinus className="size-4" aria-hidden="true" />}
                                                    onClick={() => void askToRemove(person)}
                                                    loading={looking === person.userId}
                                                    disabled={looking !== null}
                                                    aria-label={t('clientTeam.removeLabel', { name: displayName(person) })}
                                                    data-testid={`client-team-remove-${person.userId}`}
                                                >
                                                    {t('clientTeam.remove')}
                                                </Button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </section>
                            <section className="space-y-default">
                                {team.available.length === 0 ? (
                                    <div data-testid="client-team-no-staff">
                                        <p className="text-content-emphasis">{t('clientTeam.noStaff')}</p>
                                        <p className="text-content-muted">{t('clientTeam.noStaffHint')}</p>
                                    </div>
                                ) : (
                                    <FormField label={t('clientTeam.addLabel')} description={t('clientTeam.addHint')}>
                                        <div className="flex flex-wrap items-center gap-tight">
                                            <Combobox
                                                id="client-team-add"
                                                options={options}
                                                selected={options.find((o) => o.value === pick) ?? null}
                                                setSelected={(opt) => setPick(opt?.value ?? null)}
                                                placeholder={t('clientTeam.addPlaceholder')}
                                                buttonProps={{ 'aria-label': t('clientTeam.addLabel') }}
                                            />
                                            <Button
                                                variant="secondary"
                                                size="sm"
                                                onClick={handleAssign}
                                                disabled={!pick || assigning}
                                                loading={assigning}
                                                data-testid="client-team-assign"
                                            >
                                                {t('clientTeam.assign')}
                                            </Button>
                                        </div>
                                    </FormField>
                                )}
                            </section>
                        </>
                    )}
                </div>
                <ConfirmDialog
                    showModal={confirming !== null}
                    setShowModal={(open) => {
                        if (!open) setConfirming(null);
                    }}
                    tone="danger"
                    title={confirming ? t('clientTeam.removeTitle', { name: displayName(confirming), client: clientName }) : ''}
                    confirmLabel={t('clientTeam.remove')}
                    confirmDisabled={checking}
                    onConfirm={() => {
                        if (confirming) handleRemove(confirming);
                    }}
                >
                    {confirming && <LeaverAccessNotice urls={[previewUrl(confirming)]} onChecking={setChecking} />}
                </ConfirmDialog>
            </Sheet.Body>
        </Sheet>
    );
}
