'use client';

/**
 * Hold a time for a customer (Inflect Business P08.3b/3c): a schedule, the
 * person, then one of the slots the server offers for a week of the
 * schedule's own days. The hold lasts as long as the schedule says; the
 * customer confirms it from the link shown once here. Nothing is sent: the
 * seller passes the link on.
 *
 * One command id is kept per (schedule, person, start), so a retry after a
 * lost answer replays the first hold rather than making a second.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { wallClockOf } from '@/lib/crm/booking-slots';
import { useHydratedNow } from '@/lib/hooks/use-hydrated-now';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { CrmBookingSlotState } from '@/app-layer/usecases/crm/booking-schedules';
import { useCrmT } from '../_shared/use-crm-ui';
import { CustomerLinks, type CustomerLink } from './CustomerLinks';
import {
    bookingSlotsPath,
    bookingWhen,
    newBookingCommandId,
    shiftLocalDate,
    SLOT_LISTING_DAYS,
    slotsByDay,
    type BookingScheduleWire,
    type BookingSlotWire,
    type BookingWire,
} from './bookings-ui';

type Listing = {
    state: CrmBookingSlotState;
    refreshRequested: boolean;
    fromDate: string;
    timeZone: string;
    slots: BookingSlotWire[];
};
type Held = { booking: BookingWire; links: CustomerLink[] | null };
type Person = { id: string; name: string } | null;

/** Refusals that mean the offer moved: the slots are read again and the choice cleared. */
const OFFER_MOVED = new Set(['CRM_BOOKING_SLOT_TAKEN', 'CRM_BOOKING_SLOT_NOT_OFFERED', 'CRM_BOOKING_CALENDAR_NOT_FRESH']);

export function BookTimeModal({
    schedules,
    onClose,
    onHeld,
}: {
    schedules: BookingScheduleWire[];
    onClose: () => void;
    /** A hold was made (or replayed). The dialog stays open to show the customer's link. */
    onHeld: (held: BookingWire) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [scheduleId, setScheduleId] = useState<string | null>(schedules[0]?.id ?? null);
    const schedule = schedules.find((s) => s.id === scheduleId) ?? null;
    const [person, setPerson] = useState<Person>(null);
    // The first day shown: today on the schedule's own clock (null), moved a week at a time.
    // Read after the first paint, so the clock is never read while drawing.
    const now = useHydratedNow();
    const [fromDate, setFromDate] = useState<string | null>(null);
    const [startsAt, setStartsAt] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [held, setHeld] = useState<Held | null>(null);
    const commandIds = useRef(new Map<string, string>());

    const scheduleToday = schedule && now ? wallClockOf(now, schedule.timeZone).localDate : null;
    const firstDay = fromDate ?? scheduleToday;
    const path = schedule && firstDay ? bookingSlotsPath(schedule.id, firstDay, SLOT_LISTING_DAYS) : null;
    const { data: listing, error: listingError, isLoading, mutate } = useTenantSWR<Listing>(held ? null : path);
    const days = useMemo(() => slotsByDay(listing?.slots ?? []), [listing]);

    const scheduleOptions: ComboboxOption[] = useMemo(
        () => schedules.map((s) => ({ value: s.id, label: s.scheduleLabel })),
        [schedules],
    );

    const searchPeople = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ items: Array<{ id: string; fullName: string }> }>(
                    apiUrl(`/crm/people?${params.toString()}`),
                    undefined,
                    { signal },
                );
                return page.items.map((p) => ({ value: p.id, label: p.fullName }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    function pickSchedule(next: string | null) {
        setScheduleId(next);
        setStartsAt(null);
        setError(null);
        setFromDate(null);
    }

    function moveWeek(direction: 1 | -1) {
        if (!firstDay) return;
        const moved = shiftLocalDate(firstDay, direction * SLOT_LISTING_DAYS);
        setFromDate(scheduleToday && moved < scheduleToday ? scheduleToday : moved);
        setStartsAt(null);
    }

    async function hold() {
        if (!schedule) return;
        if (!person) {
            setError(t('crm.bookings.book.needPerson'));
            return;
        }
        if (!startsAt) {
            setError(t('crm.bookings.book.needSlot'));
            return;
        }
        const key = `${schedule.id}|${person.id}|${startsAt}`;
        let commandId = commandIds.current.get(key);
        if (!commandId) {
            commandId = newBookingCommandId();
            commandIds.current.set(key, commandId);
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<{ booking: BookingWire; confirmLink: { token: string; expiresAt: string } | null }>(
            apiUrl('/crm/bookings'),
            'POST',
            { scheduleId: schedule.id, personId: person.id, startsAt, commandId },
            t('crm.bookings.book.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            if (result.reason && OFFER_MOVED.has(result.reason)) {
                setStartsAt(null);
                void mutate();
            }
            return;
        }
        const link = result.body.confirmLink;
        setHeld({ booking: result.body.booking, links: link ? [{ purpose: 'CONFIRM', token: link.token, expiresAt: link.expiresAt }] : null });
        onHeld(result.body.booking);
    }

    const title = held ? t('crm.bookings.book.heldTitle') : t('crm.bookings.book.title');
    const description = held ? t('crm.bookings.book.heldDescription') : t('crm.bookings.book.description');
    const heldWhen = held ? bookingWhen(held.booking) : null;
    const atStart = !!firstDay && !!scheduleToday && firstDay <= scheduleToday;

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                {held && heldWhen ? (
                    <div className="space-y-default" id="crm-booking-held">
                        <p className="text-sm text-content-default">
                            {t('crm.bookings.book.heldSummary', {
                                person: held.booking.personName,
                                day: formatDate(heldWhen.localDate),
                                times: heldWhen.times,
                                zone: held.booking.timeZone,
                            })}
                        </p>
                        {held.links ? (
                            <CustomerLinks links={held.links} timeZone={held.booking.timeZone} />
                        ) : (
                            <InlineNotice variant="info">{t('crm.bookings.book.replayed')}</InlineNotice>
                        )}
                    </div>
                ) : (
                    <div className="space-y-default">
                        <FormField label={t('crm.bookings.book.schedule')}>
                            <Combobox
                                hideSearch={scheduleOptions.length < 8}
                                matchTriggerWidth
                                options={scheduleOptions}
                                selected={scheduleOptions.find((o) => o.value === scheduleId) ?? null}
                                setSelected={(o) => pickSchedule(o?.value ?? null)}
                                id="crm-booking-schedule"
                            />
                        </FormField>
                        <FormField label={t('crm.bookings.book.person')}>
                            <AsyncCombobox
                                id="crm-booking-person"
                                value={person?.id ?? null}
                                onChange={(o) => setPerson(o ? { id: o.value, name: String(o.label) } : null)}
                                onSearch={searchPeople}
                                placeholder={t('crm.bookings.book.personPlaceholder')}
                                searchPlaceholder={t('crm.bookings.book.personSearch')}
                                matchTriggerWidth
                            />
                        </FormField>

                        <div className="space-y-compact">
                            <div className="flex flex-wrap items-center justify-between gap-compact">
                                <Heading level={3} id="crm-booking-slots-heading">
                                    {t('crm.bookings.book.slotsHeading', { zone: listing?.timeZone ?? schedule?.timeZone ?? '' })}
                                </Heading>
                                <div className="flex items-center gap-tight">
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        icon={<ChevronLeft />}
                                        aria-label={t('crm.bookings.book.earlier')}
                                        disabled={atStart || !schedule}
                                        onClick={() => moveWeek(-1)}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        icon={<ChevronRight />}
                                        aria-label={t('crm.bookings.book.later')}
                                        disabled={!schedule}
                                        onClick={() => moveWeek(1)}
                                    />
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        icon={<RefreshCw />}
                                        aria-label={t('crm.bookings.book.reload')}
                                        disabled={!schedule}
                                        onClick={() => void mutate()}
                                    />
                                </div>
                            </div>
                            {listingError ? (
                                <InlineNotice variant="error">{t('crm.bookings.book.slotsFailed')}</InlineNotice>
                            ) : listing && listing.state !== 'OPEN' ? (
                                <InlineNotice variant="warning" id="crm-booking-slots-state">
                                    {t(`crm.bookings.book.state.${listing.state}`)}
                                    {listing.state === 'CALENDAR_NOT_FRESH' && listing.refreshRequested ? ` ${t('crm.bookings.book.refreshAsked')}` : ''}
                                </InlineNotice>
                            ) : listing && days.length === 0 ? (
                                <p className="text-sm text-content-muted" id="crm-booking-slots-none">
                                    {t('crm.bookings.book.noSlots')}
                                </p>
                            ) : isLoading && !listing ? (
                                <p className="text-sm text-content-muted">{t('crm.bookings.book.slotsLoading')}</p>
                            ) : (
                                <ul className="space-y-default" id="crm-booking-slots">
                                    {days.map((day) => (
                                        <li key={day.localDate} className="space-y-tight">
                                            <p className="text-sm font-medium text-content-default">{formatDate(day.localDate)}</p>
                                            <div className="flex flex-wrap gap-tight">
                                                {day.slots.map((slot) => {
                                                    const chosen = slot.startsAt === startsAt;
                                                    return (
                                                        <Button
                                                            key={slot.startsAt}
                                                            variant="secondary"
                                                            size="sm"
                                                            aria-pressed={chosen}
                                                            icon={chosen ? <Check /> : undefined}
                                                            onClick={() => {
                                                                setStartsAt(chosen ? null : slot.startsAt);
                                                                setError(null);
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
                        </div>
                        {error && (
                            <p className="text-sm text-content-error" role="alert" id="crm-booking-error">
                                {error}
                            </p>
                        )}
                    </div>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    {!held && (
                        <Button variant="ghost" onClick={onClose} disabled={saving}>
                            {t('crm.common.cancel')}
                        </Button>
                    )}
                    <Button
                        variant="primary"
                        onClick={held ? onClose : () => void hold()}
                        disabled={saving || (!held && !schedule)}
                        loading={saving}
                        id="crm-booking-hold"
                    >
                        {held ? t('crm.bookings.book.done') : t('crm.bookings.book.hold')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
