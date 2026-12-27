'use client';

/**
 * The organization's named module seats (Inflect Business P12.3a2; owner
 * decision 2026-12-19: "a named seat per person per module"), on the
 * modules page.
 *
 * One group per module sold by the seat and granted to the organization
 * (`ModuleSeatGroup`): the count its plans buy, the live seats, and the two
 * acts the seat routes take. Releasing asks first, because the holder loses
 * the module at once (keeping GRC and Audit); giving a seat opens
 * `AssignSeatModal`. After either, the page is read again, so every count
 * is the server's.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { apiErrorMessage } from '@/lib/api-error';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import type { OrgModuleSeatRow, OrgModuleSeats } from '@/app-layer/usecases/module-seats';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { AssignSeatModal } from './AssignSeatModal';
import { ModuleSeatGroup } from './ModuleSeatGroup';

export function ModuleSeatsSection({ seats }: { seats: OrgModuleSeats }) {
    const t = useTranslations('org.modules.seats');
    const tm = useTranslations('modules');
    const router = useRouter();
    const apiUrl = useOrgApiUrl();
    const [assigning, setAssigning] = useState<GrantedModuleId | null>(null);
    const [releasing, setReleasing] = useState<OrgModuleSeatRow | null>(null);
    const [busySeatId, setBusySeatId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const granted = seats.modules.filter((m) => m.granted);
    if (granted.length === 0) return null;

    async function release(seat: OrgModuleSeatRow) {
        setBusySeatId(seat.id);
        setError(null);
        try {
            const res = await fetch(apiUrl(`/module-seats/${encodeURIComponent(seat.id)}/release`), { method: 'POST' });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(apiErrorMessage(body, t('releaseFailed')));
                return;
            }
            router.refresh();
        } catch {
            setError(t('releaseFailed'));
        } finally {
            setBusySeatId(null);
        }
    }

    /** What giving up this seat does: nothing for now where the module is not in full use, or its plans count no seats. */
    const releaseBody = (seat: OrgModuleSeatRow) => {
        if (!seat.holder) return 'releaseConfirm.bodyReserved';
        const summary = granted.find((m) => m.module === seat.module);
        if (summary && summary.access !== 'FULL') return 'releaseConfirm.bodyNotInFull';
        return summary?.seats === null ? 'releaseConfirm.bodyUncounted' : 'releaseConfirm.body';
    };
    const holderOf = (seat: OrgModuleSeatRow) => seat.holder?.name ?? seat.holder?.email ?? t('anInvitation');

    return (
        <Card data-testid="org-module-seats">
            <div className="space-y-default">
                <div>
                    <Heading level={2} className="mb-1">{t('title')}</Heading>
                    <p className="text-sm text-content-muted">{t('description')}</p>
                </div>
                {error && (
                    <InlineNotice variant="error" icon={null}>
                        <span data-testid="org-module-seats-error">{error}</span>
                    </InlineNotice>
                )}
                {granted.map((summary) => (
                    <ModuleSeatGroup
                        key={summary.module}
                        summary={summary}
                        seats={seats.seats.filter((s) => s.module === summary.module)}
                        busySeatId={busySeatId}
                        onAssign={() => setAssigning(summary.module)}
                        onRelease={setReleasing}
                    />
                ))}
                {seats.truncated && (
                    <p className="text-sm text-content-muted" data-testid="org-module-seats-truncated">
                        {t('truncated')}
                    </p>
                )}
            </div>
            {assigning && (
                <AssignSeatModal
                    seatModule={assigning}
                    moduleName={tm(`names.${assigning}`)}
                    onClose={() => setAssigning(null)}
                    onAssigned={() => {
                        setAssigning(null);
                        router.refresh();
                    }}
                />
            )}
            <ConfirmDialog
                showModal={releasing !== null}
                setShowModal={(open) => {
                    if (!open) setReleasing(null);
                }}
                tone="warning"
                title={
                    releasing
                        ? t('releaseConfirm.title', { module: tm(`names.${releasing.module}`) })
                        : ''
                }
                description={
                    releasing
                        ? t(releaseBody(releasing), {
                              module: tm(`names.${releasing.module}`),
                              holder: holderOf(releasing),
                          })
                        : undefined
                }
                confirmLabel={t('releaseConfirm.confirm')}
                onConfirm={async () => {
                    if (releasing) await release(releasing);
                }}
                onCancel={() => setReleasing(null)}
            />
        </Card>
    );
}
