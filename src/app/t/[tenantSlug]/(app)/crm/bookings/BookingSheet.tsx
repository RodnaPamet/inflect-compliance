'use client';

/**
 * One booking beside the list (Inflect Business P08.3c): who it is with,
 * whose time, when on the host's clock, and where it stands. A person who
 * may work it cancels it while it has not started, records whether the
 * meeting happened once it has, or makes the customer's links again (the
 * earlier unused ones stop working). Every change names the version the
 * sheet read, and the sheet reads the booking again after each one.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { crmSend } from '@/lib/crm/send';
import { wallClockOf } from '@/lib/crm/booking-slots';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmHref, useCrmT } from '../_shared/use-crm-ui';
import { CancelBookingModal } from './CancelBookingModal';
import { CustomerLinks, type CustomerLink } from './CustomerLinks';
import {
    BOOKING_STATUS_VARIANT,
    bookingPath,
    bookingWhen,
    newBookingCommandId,
    type BookingCancelReason,
    type BookingOutcome,
    type BookingWire,
} from './bookings-ui';

type Dialog = { kind: 'cancel' } | { kind: 'outcome'; outcome: BookingOutcome } | { kind: 'links' } | null;

export function BookingSheet({
    bookingId,
    refreshToken,
    memberName,
    onOpenBooking,
    onSettled,
    onClose,
}: {
    bookingId: string;
    /** Changes whenever a change to any booking settles, so the sheet reads its booking again. */
    refreshToken: number;
    memberName: (userId: string | null) => string | null;
    /** Opens another booking in the sheet (the one this was moved from or to). */
    onOpenBooking: (bookingId: string) => void;
    /** A change was made: the list reads again. */
    onSettled: () => void;
    onClose: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const apiUrl = useTenantApiUrl();
    const { data: booking, error, mutate } = useTenantSWR<BookingWire>(bookingPath(bookingId));
    const [dialog, setDialog] = useState<Dialog>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
    const [links, setLinks] = useState<{ bookingId: string; items: CustomerLink[] } | null>(null);
    // One command id per opening of the links dialog: a retry replays it.
    const [linksCommandId, setLinksCommandId] = useState<string | null>(null);

    useEffect(() => {
        if (refreshToken > 0) void mutate();
    }, [refreshToken, mutate]);

    async function send<T>(path: string, body: Record<string, unknown>): Promise<T | null> {
        setBusy(true);
        setNotice(null);
        const result = await crmSend<T>(apiUrl(path), 'POST', body, t('crm.bookings.sheet.failed'));
        setBusy(false);
        if (!result.ok) {
            setNotice({
                tone: 'error',
                text: result.reason === 'CRM_STALE_VERSION' ? t('crm.bookings.sheet.stale') : result.message,
            });
            void mutate();
            return null;
        }
        onSettled();
        return result.body;
    }

    async function cancel(reason: BookingCancelReason): Promise<boolean> {
        if (!booking) return false;
        const done = await send<{ booking: BookingWire }>(bookingPath(booking.id, 'cancel'), { expectedVersion: booking.version, reason });
        if (done) setNotice({ tone: 'success', text: t('crm.bookings.sheet.cancelled') });
        return done !== null;
    }

    async function recordOutcome(outcome: BookingOutcome) {
        if (!booking) return;
        const done = await send<{ booking: BookingWire }>(bookingPath(booking.id, 'outcome'), { expectedVersion: booking.version, outcome });
        if (done) setNotice({ tone: 'success', text: t(`crm.bookings.sheet.recorded.${outcome}`) });
    }

    async function makeLinks() {
        if (!booking) return;
        const commandId = linksCommandId ?? newBookingCommandId();
        setLinksCommandId(commandId);
        const done = await send<{ links: CustomerLink[] }>(bookingPath(booking.id, 'links'), { commandId });
        if (!done) return;
        setLinksCommandId(null);
        if (done.links.length > 0) setLinks({ bookingId: booking.id, items: done.links });
        else setNotice({ tone: 'success', text: t('crm.bookings.sheet.linksReplayed') });
    }

    const when = booking ? bookingWhen(booking) : null;
    const title = booking ? booking.personName : t('crm.bookings.sheet.loading');
    const holdUntil = booking?.holdExpiresAt ? wallClockOf(new Date(booking.holdExpiresAt), booking.timeZone) : null;
    const shownLinks = booking && links?.bookingId === booking.id ? links.items : null;

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="md" title={title}>
            <Sheet.Header title={title} description={booking ? booking.scheduleLabel : undefined} />
            <Sheet.Body>
                <div className="space-y-section" id="crm-booking-sheet" data-testid="crm-booking-sheet">
                    {error && !booking && (
                        <InlineNotice variant="error" id="crm-booking-sheet-error">
                            {t('crm.bookings.sheet.loadFailed')}
                        </InlineNotice>
                    )}
                    {!booking && !error && <p className="text-sm text-content-muted">{t('crm.bookings.sheet.loading')}</p>}
                    {notice && (
                        <InlineNotice variant={notice.tone} id="crm-booking-sheet-notice">
                            {notice.text}
                        </InlineNotice>
                    )}
                    {booking && when && (
                        <>
                            {booking.calendarConflict === true && (
                                <InlineNotice variant="warning" id="crm-booking-sheet-conflict">
                                    {t('crm.bookings.sheet.conflict')}
                                </InlineNotice>
                            )}
                            {booking.hostAway === true && (
                                <InlineNotice variant="warning" id="crm-booking-sheet-host-away">
                                    {t(booking.status === 'HELD' ? 'crm.bookings.sheet.hostAwayHeld' : 'crm.bookings.sheet.hostAway')}
                                </InlineNotice>
                            )}
                            {(booking.can.cancel || booking.can.recordOutcome || booking.can.issueLinks) && (
                                <div className="flex flex-wrap gap-compact" id="crm-booking-sheet-commands">
                                    {booking.can.issueLinks && (
                                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDialog({ kind: 'links' })} id="crm-booking-sheet-links">
                                            {t('crm.bookings.sheet.newLinks')}
                                        </Button>
                                    )}
                                    {booking.can.recordOutcome &&
                                        (['ATTENDED', 'NO_SHOW'] as const).map((outcome) => (
                                            <Button
                                                key={outcome}
                                                variant="secondary"
                                                size="sm"
                                                disabled={busy}
                                                onClick={() => setDialog({ kind: 'outcome', outcome })}
                                                id={`crm-booking-sheet-outcome-${outcome.toLowerCase()}`}
                                            >
                                                {t(`crm.bookings.sheet.outcomeButton.${outcome}`)}
                                            </Button>
                                        ))}
                                    {booking.can.cancel && (
                                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDialog({ kind: 'cancel' })} id="crm-booking-sheet-cancel">
                                            {t('crm.bookings.sheet.cancel')}
                                        </Button>
                                    )}
                                </div>
                            )}
                            {shownLinks && <CustomerLinks links={shownLinks} timeZone={booking.timeZone} />}
                            <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr] md:items-center">
                                <dt className="text-content-muted">{t('crm.bookings.field.person')}</dt>
                                <dd>
                                    <Link href={href(`crm/people/${booking.personId}`)} className="text-content-info hover:underline" id="crm-booking-sheet-person">
                                        {booking.personName}
                                    </Link>
                                </dd>
                                <dt className="text-content-muted">{t('crm.bookings.field.when')}</dt>
                                <dd id="crm-booking-sheet-when">
                                    {formatDate(when.localDate)} {t('crm.bookings.timesInZone', { times: when.times, zone: booking.timeZone })}
                                </dd>
                                <dt className="text-content-muted">{t('crm.bookings.field.status')}</dt>
                                <dd className="flex flex-wrap items-center gap-compact">
                                    <StatusBadge variant={BOOKING_STATUS_VARIANT[booking.status]} size="sm">
                                        {t(`crm.bookings.status.${booking.status}`)}
                                    </StatusBadge>
                                    {holdUntil && (
                                        <span className="text-xs text-content-muted" id="crm-booking-sheet-hold">
                                            {t('crm.bookings.sheet.holdUntil', { day: formatDate(holdUntil.localDate), time: holdUntil.localTime })}
                                        </span>
                                    )}
                                </dd>
                                <dt className="text-content-muted">{t('crm.bookings.field.host')}</dt>
                                <dd>{memberName(booking.hostUserId) ?? t('crm.common.unknownMember')}</dd>
                                <dt className="text-content-muted">{t('crm.bookings.field.createdBy')}</dt>
                                <dd>
                                    {t('crm.bookings.sheet.createdBy', {
                                        who: memberName(booking.createdByUserId) ?? t('crm.common.unknownMember'),
                                        when: formatDateTime(booking.createdAt),
                                    })}
                                </dd>
                                {booking.confirmedAt && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.bookings.field.confirmedAt')}</dt>
                                        <dd>{formatDateTime(booking.confirmedAt)}</dd>
                                    </>
                                )}
                                {booking.cancelledAt && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.bookings.field.cancelledAt')}</dt>
                                        <dd id="crm-booking-sheet-cancelled">
                                            {t('crm.bookings.sheet.cancelledBy', {
                                                when: formatDateTime(booking.cancelledAt),
                                                by: t(`crm.bookings.cancelledBy.${booking.cancelledBy ?? 'SYSTEM'}`),
                                                reason: t(`crm.bookings.cancelReason.${booking.cancelReason ?? 'OTHER'}`),
                                            })}
                                        </dd>
                                    </>
                                )}
                                {booking.outcomeAt && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.bookings.field.outcomeAt')}</dt>
                                        <dd>{formatDateTime(booking.outcomeAt)}</dd>
                                    </>
                                )}
                                {booking.rescheduledFromId && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.bookings.field.movedFrom')}</dt>
                                        <dd>
                                            <Button variant="ghost" size="sm" onClick={() => onOpenBooking(booking.rescheduledFromId!)} id="crm-booking-sheet-from">
                                                {t('crm.bookings.sheet.openEarlier')}
                                            </Button>
                                        </dd>
                                    </>
                                )}
                                {booking.rescheduledToId && (
                                    <>
                                        <dt className="text-content-muted">{t('crm.bookings.field.movedTo')}</dt>
                                        <dd>
                                            <Button variant="ghost" size="sm" onClick={() => onOpenBooking(booking.rescheduledToId!)} id="crm-booking-sheet-to">
                                                {t('crm.bookings.sheet.openLater')}
                                            </Button>
                                        </dd>
                                    </>
                                )}
                            </dl>
                        </>
                    )}
                </div>
            </Sheet.Body>
            {booking && dialog?.kind === 'cancel' && (
                <CancelBookingModal onClose={() => setDialog(null)} onCancel={cancel} />
            )}
            {booking && (
                <ConfirmDialog
                    showModal={dialog?.kind === 'outcome'}
                    setShowModal={(next) => {
                        if (!next) setDialog(null);
                    }}
                    tone="info"
                    title={t('crm.bookings.sheet.outcomeTitle')}
                    description={dialog?.kind === 'outcome' ? t(`crm.bookings.sheet.outcomeBody.${dialog.outcome}`) : undefined}
                    confirmLabel={dialog?.kind === 'outcome' ? t(`crm.bookings.sheet.outcomeConfirm.${dialog.outcome}`) : undefined}
                    cancelLabel={t('crm.common.cancel')}
                    onConfirm={async () => {
                        if (dialog?.kind === 'outcome') await recordOutcome(dialog.outcome);
                    }}
                    onCancel={() => setDialog(null)}
                />
            )}
            {booking && (
                <ConfirmDialog
                    showModal={dialog?.kind === 'links'}
                    setShowModal={(next) => {
                        if (!next) setDialog(null);
                    }}
                    tone="info"
                    title={t('crm.bookings.sheet.linksTitle')}
                    description={t(booking.status === 'HELD' ? 'crm.bookings.sheet.linksBodyHeld' : 'crm.bookings.sheet.linksBodyConfirmed')}
                    confirmLabel={t('crm.bookings.sheet.linksConfirm')}
                    cancelLabel={t('crm.common.cancel')}
                    onConfirm={makeLinks}
                    onCancel={() => setDialog(null)}
                />
            )}
        </Sheet>
    );
}
