'use client';

/**
 * CRM's booking schedules, the list (Inflect Business P08.3c): every schedule
 * the workspace keeps, active, paused or archived, with its host, calendar,
 * zone, meeting length and weekly hours. A schedule opens in a dialog where
 * its rules are changed, booking is paused or resumed, and it is archived;
 * the list reads again after each change.
 *
 * The list is the schedules route (`GET /admin/crm/booking-schedules`),
 * paused and archived ones included; the first answer is the server's.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantMembers } from '@/components/ui/user-combobox';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { ScheduleFormModal, type CalendarOption } from './ScheduleFormModal';
import { SCHEDULE_STATUS_VARIANT, SCHEDULES_LIST_PATH, weekSummary, type ScheduleWire } from './booking-schedule-ui';

type Notice = { variant: 'success' | 'warning'; text: string };
type ListWire = { items: ScheduleWire[] };

export function BookingSchedulesClient({ initial, calendars }: { initial: ListWire; calendars: CalendarOption[] }) {
    const t = useTranslations('modules');
    const { tenantSlug } = useTenantContext();
    const roster = useTenantMembers(tenantSlug);
    const { data, error, mutate } = useTenantSWR<ListWire>(SCHEDULES_LIST_PATH, { fallbackData: initial });
    const [editing, setEditing] = useState<{ mode: 'add' } | { mode: 'edit'; id: string } | null>(null);
    const [notice, setNotice] = useState<Notice | null>(null);
    const schedules = data?.items ?? [];
    const calendarLabel = (id: string) => calendars.find((c) => c.id === id)?.label ?? t('crm.settings.bookingSchedules.calendarGone');
    const memberName = (id: string) => {
        const m = (roster.data ?? []).find((r) => r.id === id);
        return m?.name?.trim() || m?.email || t('crm.common.unknownMember');
    };
    const open = editing?.mode === 'edit' ? (schedules.find((s) => s.id === editing.id) ?? null) : null;

    return (
        <div className="space-y-section">
            <div className="flex flex-wrap items-center justify-between gap-default">
                <p className="text-sm text-content-muted max-w-2xl">{t('crm.settings.bookingSchedules.calendarNote')}</p>
                <Button
                    variant="secondary"
                    icon={<Plus />}
                    onClick={() => {
                        setNotice(null);
                        setEditing({ mode: 'add' });
                    }}
                    disabled={calendars.length === 0}
                    id="crm-booking-schedules-add"
                >
                    {t('crm.settings.bookingSchedules.add')}
                </Button>
            </div>
            {calendars.length === 0 && (
                <InlineNotice variant="info" id="crm-booking-schedules-no-calendar">
                    {t('crm.settings.bookingSchedules.noCalendarHint')}
                </InlineNotice>
            )}
            {error && !data ? (
                <InlineNotice variant="error" id="crm-booking-schedules-error">
                    {t('crm.common.loadFailed')}
                </InlineNotice>
            ) : notice ? (
                <InlineNotice variant={notice.variant} id="crm-booking-schedules-notice">
                    {notice.text}
                </InlineNotice>
            ) : null}
            {schedules.length === 0 ? (
                <EmptyState title={t('crm.settings.bookingSchedules.emptyTitle')} description={t('crm.settings.bookingSchedules.emptyDesc')} />
            ) : (
                <ul className="space-y-compact" id="crm-booking-schedules-list">
                    {schedules.map((schedule) => (
                        <ShadedRow as="li" key={schedule.id} padding="none">
                            <button
                                type="button"
                                className="flex w-full flex-wrap items-center gap-default p-3 text-left text-sm"
                                onClick={() => {
                                    setNotice(null);
                                    setEditing({ mode: 'edit', id: schedule.id });
                                }}
                                id={`crm-booking-schedules-open-${schedule.id}`}
                            >
                                <span className="min-w-0 flex-1 space-y-tight">
                                    <span className="block font-semibold text-content-default">{schedule.scheduleLabel}</span>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.bookingSchedules.rowWho', {
                                            host: memberName(schedule.hostUserId),
                                            calendar: calendarLabel(schedule.connectionId),
                                        })}
                                    </span>
                                    <span className="block text-content-muted">
                                        {t('crm.settings.bookingSchedules.rowRules', {
                                            minutes: schedule.durationMinutes,
                                            zone: schedule.timeZone,
                                        })}
                                    </span>
                                    <span className="block text-content-muted">
                                        {weekSummary(schedule)
                                            .map((d) => `${t(`crm.settings.bookingSchedules.weekdayShort.${d.weekday}` as Parameters<typeof t>[0])} ${d.ranges}`)
                                            .join(' · ')}
                                    </span>
                                </span>
                                <StatusBadge variant={SCHEDULE_STATUS_VARIANT[schedule.status]} size="sm">
                                    {t(`crm.settings.bookingSchedules.status.${schedule.status}` as Parameters<typeof t>[0])}
                                </StatusBadge>
                                <ChevronRight className="size-4 text-content-muted" aria-hidden="true" />
                            </button>
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {editing && (editing.mode === 'add' || open) && (
                <ScheduleFormModal
                    schedule={editing.mode === 'add' ? null : open}
                    calendars={calendars}
                    onClose={() => setEditing(null)}
                    onDone={(text) => {
                        setEditing(null);
                        setNotice({ variant: 'success', text });
                        void mutate();
                    }}
                    onStale={() => {
                        setEditing(null);
                        setNotice({ variant: 'warning', text: t('crm.settings.bookingSchedules.stale') });
                        void mutate();
                    }}
                />
            )}
        </div>
    );
}
