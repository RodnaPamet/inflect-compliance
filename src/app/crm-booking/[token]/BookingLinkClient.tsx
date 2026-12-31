'use client';

/**
 * A customer's booking link (Inflect Business P08.3d). The link is the whole
 * credential: the page reads `/api/crm-booking/<token>` and shows the meeting
 * on its host's clock with the zone named, and, while the link still can,
 * its one act: confirm a held time, move a confirmed meeting to another
 * offered time, or cancel it. A link the server found opens nothing reads
 * nothing, and every refusal of a link the API will not open is one 404;
 * both read here as "this link opens nothing".
 *
 * An act's answer is the booking as it now stands and, for a confirmation
 * or a move, the new links, shown once. Posting again to a used link shows
 * what it did (`replayed`) and does nothing more. Nothing here names a
 * person, a host or a calendar: the API gives none.
 */
import { useState, useSyncExternalStore } from 'react';
import useSWR from 'swr';
import { useLocale, useTranslations } from 'next-intl';
import { AppIcon } from '@/components/icons/AppIcon';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { SkeletonCard } from '@/components/ui/skeleton';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { dateFormattersFor } from '@inflect/ui/lib/format-date';
import { bookingWhen, shiftLocalDate } from '@/lib/crm/booking-display';
import { wallClockOf } from '@/lib/crm/booking-slots';
import { crmSend } from '@/lib/crm/send';
import { NewBookingLinks } from './NewBookingLinks';
import { RescheduleTimes } from './RescheduleTimes';
import {
    BOOKING_LINK_STATUS_VARIANT,
    bookingLinkApiPath,
    cannotMove,
    linkCanAct,
    refusalKeyOf,
    refusalMovesTheBooking,
    type BookingLinkActResult,
    type BookingLinkView,
} from './booking-link-ui';

/** The week of offered times a reschedule link shows at once. */
const WEEK_DAYS = 7;

class LinkOpensNothing extends Error {}

async function readView(url: string): Promise<BookingLinkView> {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.status === 404) throw new LinkOpensNothing('not found');
    if (!res.ok) throw new Error(`read failed: ${res.status}`);
    return (await res.json()) as BookingLinkView;
}

const noSubscribe = () => () => {};
const viewerTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

interface Acted {
    purpose: BookingLinkView['purpose'];
    links: BookingLinkActResult['links'];
    replayed: boolean;
}

interface BookingLinkClientProps {
    token: string;
    /** The server's check of the link: false shows that it opens nothing, and reads nothing. */
    opens: boolean;
}

export default function BookingLinkClient({ token, opens }: BookingLinkClientProps) {
    const t = useTranslations('modules.crm.bookingLink');
    const dates = dateFormattersFor(useLocale());
    const dayLabel = (localDate: string) => `${dates.formatWeekdayShort(localDate)}, ${dates.formatDateLong(localDate)}`;
    // The reader's own zone, once in the browser; the page leads with the host's.
    const ownZone = useSyncExternalStore(noSubscribe, viewerTimeZone, () => null);

    // The week a reschedule link shows: the server's first week (null), moved a week at a time.
    const [fromDate, setFromDate] = useState<string | null>(null);
    const [firstWeek, setFirstWeek] = useState<string | null>(null);
    const path = bookingLinkApiPath(token, fromDate);
    const { data: view, error, isLoading, mutate } = useSWR<BookingLinkView>(opens ? path : null, readView, {
        revalidateOnFocus: false,
        shouldRetryOnError: false,
        keepPreviousData: true,
    });

    const [acting, setActing] = useState(false);
    const [acted, setActed] = useState<Acted | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);

    async function act(body: { startsAt?: string }) {
        if (!view || acting) return;
        setActing(true);
        setRefusal(null);
        const result = await crmSend<BookingLinkActResult>(bookingLinkApiPath(token, null), 'POST', body, t('refusal.other'));
        setActing(false);
        if (result.ok) {
            setActed({ purpose: view.purpose, links: result.body.links, replayed: result.body.replayed });
            await mutate(result.body.view, { revalidate: false });
            return;
        }
        const key = refusalKeyOf(result);
        setRefusal(t(`refusal.${key}`));
        if (refusalMovesTheBooking(key)) await mutate();
    }

    if (!opens || error) {
        const opensNothing = !opens || error instanceof LinkOpensNothing;
        return (
            <div className="min-h-screen bg-bg-page flex items-center justify-center p-6">
                <Card className="max-w-md text-center space-y-default" id={opensNothing ? 'crm-booking-link-not-found' : 'crm-booking-link-failed'}>
                    <div>
                        <AppIcon name="lock" size={48} className="text-content-muted" />
                    </div>
                    <Heading level={1}>{opensNothing ? t('notFoundTitle') : t('failed')}</Heading>
                    {opensNothing ? (
                        <p className="text-sm text-content-muted">{t('notFoundHint')}</p>
                    ) : (
                        <Button variant="secondary" onClick={() => void mutate()}>
                            {t('tryAgain')}
                        </Button>
                    )}
                </Card>
            </div>
        );
    }

    if (!view) {
        return (
            <div className="min-h-screen bg-bg-page flex items-center justify-center p-6">
                <div className="w-full max-w-md">
                    <SkeletonCard lines={3} />
                </div>
            </div>
        );
    }

    const { booking } = view;
    const when = bookingWhen(booking);
    const ownWhen = ownZone && ownZone !== booking.timeZone ? bookingWhen({ ...booking, timeZone: ownZone }) : null;
    const heldUntil = booking.holdExpiresAt ? wallClockOf(new Date(booking.holdExpiresAt), booking.timeZone) : null;
    const movedWhen = view.movedTo ? bookingWhen(view.movedTo) : null;
    const listing = view.can.reschedule ? view.slots : null;

    return (
        <div className="min-h-screen bg-bg-page text-content-default">
            <main className="max-w-xl mx-auto p-6 space-y-section">
                <Card className="space-y-default" id="crm-booking-link">
                    <div className="flex flex-wrap items-start justify-between gap-compact">
                        <Heading level={1}>{t(`heading.${view.purpose}`)}</Heading>
                        <StatusBadge variant={BOOKING_LINK_STATUS_VARIANT[booking.status]} id="crm-booking-link-status">
                            {t(`status.${booking.status}`)}
                        </StatusBadge>
                    </div>
                    <div className="space-y-tight">
                        <p className="text-base font-medium" id="crm-booking-link-label">
                            {booking.scheduleLabel}
                        </p>
                        <p className="text-base" id="crm-booking-link-when">
                            {t('when', { day: dayLabel(when.localDate), times: when.times })}
                        </p>
                        <p className="text-sm text-content-muted" id="crm-booking-link-zone">
                            {t('zone', { zone: booking.timeZone })} {t('duration', { minutes: booking.durationMinutes })}
                        </p>
                        {ownWhen && (
                            <p className="text-sm text-content-muted" id="crm-booking-link-own-zone">
                                {t('yourZone', { zone: ownZone ?? '', day: dayLabel(ownWhen.localDate), times: ownWhen.times })}
                            </p>
                        )}
                    </div>
                </Card>

                {refusal && (
                    <InlineNotice variant="error" id="crm-booking-link-refusal">
                        {refusal}
                    </InlineNotice>
                )}

                {acted ? (
                    <div className="space-y-default">
                        <InlineNotice variant={acted.replayed ? 'info' : 'success'} id="crm-booking-link-done">
                            {acted.replayed
                                ? t('replayed')
                                : acted.purpose === 'CONFIRM'
                                  ? t('confirmed')
                                  : acted.purpose === 'CANCEL'
                                    ? t('cancelled')
                                    : movedWhen && view.movedTo
                                      ? t('moved', { day: dayLabel(movedWhen.localDate), times: movedWhen.times, zone: view.movedTo.timeZone })
                                      : t('closed.RESCHEDULED')}
                        </InlineNotice>
                        {acted.links.length > 0 && <NewBookingLinks links={acted.links} timeZone={view.movedTo?.timeZone ?? booking.timeZone} />}
                    </div>
                ) : view.can.confirm ? (
                    <Card className="space-y-default" id="crm-booking-confirm">
                        {heldUntil && (
                            <p className="text-sm" id="crm-booking-hold-until">
                                {t('holdUntil', { day: dayLabel(heldUntil.localDate), time: heldUntil.localTime, zone: booking.timeZone })}
                            </p>
                        )}
                        <div className="flex justify-end">
                            <Button variant="primary" id="crm-booking-confirm-button" loading={acting} onClick={() => void act({})}>
                                {t('confirm')}
                            </Button>
                        </div>
                    </Card>
                ) : view.can.cancel ? (
                    <Card className="space-y-default" id="crm-booking-cancel">
                        <p className="text-sm">{t('cancelPrompt')}</p>
                        <div className="flex justify-end">
                            <Button variant="destructive" id="crm-booking-cancel-button" loading={acting} onClick={() => void act({})}>
                                {t('cancel')}
                            </Button>
                        </div>
                    </Card>
                ) : listing ? (
                    <Card>
                        <RescheduleTimes
                            listing={listing}
                            timeZone={booking.timeZone}
                            atStart={fromDate === null}
                            // Only a week not read yet hides the times: a week read before stays on screen while it is read again.
                            reading={isLoading}
                            moving={acting}
                            onWeek={(direction) => {
                                // The server's first week is the earliest the link offers; it is shown as `null`.
                                const first = fromDate === null ? listing.fromDate : firstWeek;
                                if (fromDate === null) setFirstWeek(listing.fromDate);
                                const moved = shiftLocalDate(fromDate ?? listing.fromDate, direction * WEEK_DAYS);
                                setFromDate(first !== null && moved <= first ? null : moved);
                            }}
                            onReload={() => void mutate()}
                            onMove={(startsAt) => void act({ startsAt })}
                        />
                    </Card>
                ) : !linkCanAct(view) ? (
                    <InlineNotice variant="info" id="crm-booking-link-closed">
                        {t(cannotMove(view) ? 'closed.CANNOT_MOVE' : `closed.${booking.status}`)}
                        {movedWhen && view.movedTo
                            ? ` ${t('movedTo', { day: dayLabel(movedWhen.localDate), times: movedWhen.times, zone: view.movedTo.timeZone })}`
                            : ''}
                    </InlineNotice>
                ) : null}
            </main>
        </div>
    );
}
