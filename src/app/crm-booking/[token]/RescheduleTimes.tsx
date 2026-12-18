'use client';

/**
 * The times a reschedule link may move a meeting to (Inflect Business
 * P08.3d): the server's offered starts for a week, on the host's clock, a
 * week at a time. Choosing one and moving is one post of the link; the link
 * then is used.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Check, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { dateFormattersFor } from '@inflect/ui/lib/format-date';
import { slotsByDay } from '@/lib/crm/booking-display';
import type { BookingLinkView } from './booking-link-ui';

type Listing = NonNullable<BookingLinkView['slots']>;

export interface RescheduleTimesProps {
    listing: Listing;
    timeZone: string;
    /** Whether the week shown is the first the link offers. */
    atStart: boolean;
    /** A new week is being read. */
    reading: boolean;
    moving: boolean;
    onWeek: (direction: -1 | 1) => void;
    onReload: () => void;
    onMove: (startsAt: string) => void;
}

export function RescheduleTimes({ listing, timeZone, atStart, reading, moving, onWeek, onReload, onMove }: RescheduleTimesProps) {
    const t = useTranslations('modules.crm.bookingLink');
    const dates = dateFormattersFor(useLocale());
    const [chosen, setChosen] = useState<string | null>(null);
    const [asked, setAsked] = useState(false);
    const days = useMemo(() => slotsByDay(listing.items), [listing]);
    // A choice the listing no longer offers is no choice.
    const choice = chosen && listing.items.some((s) => s.startsAt === chosen) ? chosen : null;
    const busy = reading || moving;

    return (
        <section className="space-y-default" id="crm-booking-reschedule" aria-labelledby="crm-booking-slots-heading">
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <Heading level={3} id="crm-booking-slots-heading">
                    {t('slotsHeading', { zone: timeZone })}
                </Heading>
                <div className="flex items-center gap-tight">
                    <Button
                        variant="ghost"
                        size="sm"
                        icon={<ChevronLeft />}
                        aria-label={t('earlier')}
                        disabled={atStart || busy}
                        onClick={() => onWeek(-1)}
                    />
                    <Button variant="ghost" size="sm" icon={<ChevronRight />} aria-label={t('later')} disabled={busy} onClick={() => onWeek(1)} />
                    <Button variant="ghost" size="sm" icon={<RefreshCw />} aria-label={t('reload')} disabled={busy} onClick={onReload} />
                </div>
            </div>
            {listing.state !== 'OPEN' ? (
                <InlineNotice variant="warning" id="crm-booking-slots-state">
                    {t(`slotState.${listing.state}`)}
                </InlineNotice>
            ) : reading ? (
                <p className="text-sm text-content-muted">{t('slotsLoading')}</p>
            ) : days.length === 0 ? (
                <div id="crm-booking-slots-none">
                    <p className="text-sm font-medium text-content-default">{t('noSlots')}</p>
                    <p className="text-sm text-content-muted">{t('noSlotsHint')}</p>
                </div>
            ) : (
                <ul className="space-y-default" id="crm-booking-slots">
                    {days.map((day) => (
                        <li key={day.localDate} className="space-y-tight">
                            <p className="text-sm font-medium text-content-default">
                                {dates.formatWeekdayShort(day.localDate)}, {dates.formatDateLong(day.localDate)}
                            </p>
                            <div className="flex flex-wrap gap-tight">
                                {day.slots.map((slot) => {
                                    const on = slot.startsAt === choice;
                                    return (
                                        <Button
                                            key={slot.startsAt}
                                            variant="secondary"
                                            size="sm"
                                            aria-pressed={on}
                                            icon={on ? <Check /> : undefined}
                                            disabled={moving}
                                            onClick={() => {
                                                setChosen(on ? null : slot.startsAt);
                                                setAsked(false);
                                            }}
                                        >
                                            {slot.localTime}
                                        </Button>
                                    );
                                })}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {asked && !choice && (
                <p className="text-sm text-content-error" role="alert" id="crm-booking-choose">
                    {t('chooseSlot')}
                </p>
            )}
            <div className="flex justify-end">
                <Button
                    variant="primary"
                    id="crm-booking-move"
                    loading={moving}
                    disabled={reading || listing.state !== 'OPEN'}
                    onClick={() => {
                        if (!choice) {
                            setAsked(true);
                            return;
                        }
                        onMove(choice);
                    }}
                >
                    {t('move')}
                </Button>
            </div>
        </section>
    );
}
