'use client';

/**
 * Adds a booking schedule or changes one (Inflect Business P08.3c).
 *
 * A new schedule names a calendar and a host named on it, both fixed once it
 * exists. Its rules (name, zone, weekly hours, closed days and the numbers)
 * are checked here as the server checks them, and a change sends only what
 * differs, with the version read; a stale refusal reloads the list and asks
 * the person to make the change again. Booking is paused and resumed here,
 * and the schedule archived (final). An archived schedule opens read-only.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@/components/ui/typography';
import { UserCombobox } from '@/components/ui/user-combobox';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { ArchiveScheduleDialog } from './ArchiveScheduleDialog';
import { ClosedDatesField } from './ClosedDatesField';
import { WeeklyHoursField } from './WeeklyHoursField';
import {
    createScheduleBody,
    newScheduleForm,
    SCHEDULE_LABEL_MAX,
    SCHEDULE_NUMBER_FIELDS,
    scheduleChangeBody,
    scheduleFormOf,
    schedulePath,
    SCHEDULES_PATH,
    scheduleStatusBody,
    zoneOptions,
    type ScheduleForm,
    type ScheduleFormProblem,
    type ScheduleWire,
} from './booking-schedule-ui';

export interface CalendarOption {
    id: string;
    label: string;
    assigneeUserIds: string[];
}

export function ScheduleFormModal({
    schedule,
    calendars,
    onClose,
    onDone,
    onStale,
}: {
    /** The schedule as listed, or null to add one. */
    schedule: ScheduleWire | null;
    calendars: CalendarOption[];
    onClose: () => void;
    /** After a change: the sentence to show. */
    onDone: (text: string) => void;
    /** After a stale refusal. */
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const [form, setForm] = useState<ScheduleForm>(() => (schedule ? scheduleFormOf(schedule) : newScheduleForm()));
    const [busy, setBusy] = useState<'save' | 'status' | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [archiving, setArchiving] = useState(false);
    const editable = schedule === null || schedule.can.manage;
    const disabled = busy !== null || !editable;

    const calendar = calendars.find((c) => c.id === form.connectionId) ?? null;
    const calendarOptions: ComboboxOption[] = calendars.map((c) => ({ value: c.id, label: c.label }));
    const zones = useMemo(() => zoneOptions(form.timeZone).map((z) => ({ value: z, label: z })), [form.timeZone]);
    const numberLabel = (field: string) => t(`crm.settings.bookingSchedules.number.${field}` as Parameters<typeof t>[0]);
    const dayName = (weekday: number) => t(`crm.settings.bookingSchedules.weekday.${weekday}` as Parameters<typeof t>[0]);

    function problemText(problem: ScheduleFormProblem): string {
        switch (problem.field) {
            case 'scheduleLabel':
                return t('crm.settings.bookingSchedules.problem.label', { max: SCHEDULE_LABEL_MAX });
            case 'connectionId':
                return t('crm.settings.bookingSchedules.problem.calendar');
            case 'hostUserId':
                return t('crm.settings.bookingSchedules.problem.host');
            case 'timeZone':
                return t('crm.settings.bookingSchedules.problem.zone');
            case 'number':
                return problem.step > 1
                    ? t('crm.settings.bookingSchedules.problem.numberStep', { field: numberLabel(problem.number), min: problem.min, max: problem.max, step: problem.step })
                    : t('crm.settings.bookingSchedules.problem.number', { field: numberLabel(problem.number), min: problem.min, max: problem.max });
            case 'hours':
                return problem.problem === 'NONE' ? t('crm.settings.bookingSchedules.problem.hoursMissing') : t('crm.settings.bookingSchedules.problem.tooManyHours');
            case 'window':
                return t(`crm.settings.bookingSchedules.problem.window${problem.problem}` as Parameters<typeof t>[0], { day: dayName(problem.weekday) });
            case 'closedDates':
                return t('crm.settings.bookingSchedules.problem.closed');
        }
    }

    async function save() {
        setError(null);
        if (schedule === null) {
            const built = createScheduleBody(form);
            if (!built.ok) {
                setError(problemText(built.problem));
                return;
            }
            setBusy('save');
            const result = await crmSend<ScheduleWire>(apiUrl(SCHEDULES_PATH), 'POST', built.body, t('crm.settings.saveFailed'));
            setBusy(null);
            if (result.ok) onDone(t('crm.settings.bookingSchedules.added', { name: result.body.scheduleLabel }));
            else setError(result.message);
            return;
        }
        const built = scheduleChangeBody(schedule, form);
        if (!built.ok) {
            setError(problemText(built.problem));
            return;
        }
        if (built.body === null) {
            onClose();
            return;
        }
        setBusy('save');
        const result = await crmSend<ScheduleWire>(apiUrl(schedulePath(schedule.id)), 'PATCH', built.body, t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) onDone(t('crm.settings.bookingSchedules.saved', { name: result.body.scheduleLabel }));
        else if (result.reason === 'CRM_STALE_VERSION') onStale();
        else setError(result.message);
    }

    async function moveTo(status: ScheduleWire['status']) {
        if (!schedule) return;
        setError(null);
        setBusy('status');
        const result = await crmSend<ScheduleWire>(apiUrl(schedulePath(schedule.id)), 'PATCH', scheduleStatusBody(schedule, status), t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) onDone(t(`crm.settings.bookingSchedules.moved.${status}` as Parameters<typeof t>[0], { name: result.body.scheduleLabel }));
        else if (result.reason === 'CRM_STALE_VERSION') onStale();
        else setError(result.message);
    }

    const title = schedule ? schedule.scheduleLabel : t('crm.settings.bookingSchedules.addTitle');
    const description = schedule
        ? editable
            ? t('crm.settings.bookingSchedules.editBody')
            : t('crm.settings.bookingSchedules.archivedBody')
        : t('crm.settings.bookingSchedules.addBody');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && busy === null) onClose();
            }}
            title={title}
            description={description}
            size="xl"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-section"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <div className="space-y-default">
                        <FormField label={t('crm.settings.bookingSchedules.labelField')} required>
                            <Input
                                id="crm-booking-schedule-label"
                                value={form.scheduleLabel}
                                maxLength={SCHEDULE_LABEL_MAX}
                                autoComplete="off"
                                disabled={disabled}
                                onChange={(e) => setForm((f) => ({ ...f, scheduleLabel: e.target.value }))}
                            />
                        </FormField>
                        {schedule ? (
                            <p className="text-sm text-content-muted" id="crm-booking-schedule-fixed">
                                {t('crm.settings.bookingSchedules.fixedNote', {
                                    calendar: calendars.find((c) => c.id === schedule.connectionId)?.label ?? t('crm.settings.bookingSchedules.calendarGone'),
                                })}
                            </p>
                        ) : (
                            <div className="grid gap-default md:grid-cols-2">
                                <FormField label={t('crm.settings.bookingSchedules.calendarField')} required>
                                    <Combobox
                                        hideSearch={calendarOptions.length <= 8}
                                        id="crm-booking-schedule-calendar"
                                        options={calendarOptions}
                                        selected={calendarOptions.find((o) => o.value === form.connectionId) ?? null}
                                        setSelected={(o) => setForm((f) => ({ ...f, connectionId: o?.value ?? null, hostUserId: null }))}
                                        matchTriggerWidth
                                        buttonProps={{ className: 'w-full' }}
                                        caret
                                    />
                                </FormField>
                                <FormField label={t('crm.settings.bookingSchedules.hostField')} description={t('crm.settings.bookingSchedules.hostHint')} required>
                                    <UserCombobox
                                        tenantSlug={tenantSlug}
                                        seatsOf="CRM"
                                        id="crm-booking-schedule-host"
                                        selectedId={form.hostUserId}
                                        disabled={disabled || !calendar}
                                        filter={(m) => calendar?.assigneeUserIds.includes(m.id) ?? false}
                                        placeholder={t('crm.settings.bookingSchedules.hostPlaceholder')}
                                        forceDropdown
                                        matchTriggerWidth
                                        onChange={(userId) => setForm((f) => ({ ...f, hostUserId: userId }))}
                                    />
                                </FormField>
                            </div>
                        )}
                        <FormField label={t('crm.settings.bookingSchedules.zoneField')} description={t('crm.settings.bookingSchedules.zoneHint')} required>
                            <Combobox
                                id="crm-booking-schedule-zone"
                                options={zones}
                                selected={zones.find((o) => o.value === form.timeZone) ?? null}
                                setSelected={(o) => o && setForm((f) => ({ ...f, timeZone: o.value }))}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full', disabled }}
                                caret
                            />
                        </FormField>
                    </div>

                    <section className="space-y-default" aria-labelledby="crm-booking-schedule-hours-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="crm-booking-schedule-hours-heading">
                                {t('crm.settings.bookingSchedules.hoursHeading')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('crm.settings.bookingSchedules.hoursBody')}</p>
                        </div>
                        <WeeklyHoursField hours={form.hours} disabled={disabled} onChange={(hours) => setForm((f) => ({ ...f, hours }))} />
                    </section>

                    <section className="space-y-default" aria-labelledby="crm-booking-schedule-rules-heading">
                        <Heading level={3} id="crm-booking-schedule-rules-heading">
                            {t('crm.settings.bookingSchedules.rulesHeading')}
                        </Heading>
                        <div className="grid gap-default md:grid-cols-2">
                            {SCHEDULE_NUMBER_FIELDS.map((field) => (
                                <FormField
                                    key={field}
                                    label={numberLabel(field)}
                                    description={t(`crm.settings.bookingSchedules.numberHint.${field}` as Parameters<typeof t>[0])}
                                    required
                                >
                                    <Input
                                        id={`crm-booking-schedule-${field}`}
                                        inputMode="numeric"
                                        value={form.numbers[field]}
                                        maxLength={6}
                                        disabled={disabled}
                                        onChange={(e) => setForm((f) => ({ ...f, numbers: { ...f.numbers, [field]: e.target.value } }))}
                                    />
                                </FormField>
                            ))}
                        </div>
                    </section>

                    <section className="space-y-default" aria-labelledby="crm-booking-schedule-closed-heading">
                        <div className="space-y-tight">
                            <Heading level={3} id="crm-booking-schedule-closed-heading">
                                {t('crm.settings.bookingSchedules.closedHeading')}
                            </Heading>
                            <p className="text-sm text-content-muted">{t('crm.settings.bookingSchedules.closedBody')}</p>
                        </div>
                        <ClosedDatesField dates={form.closedDates} disabled={disabled} onChange={(closedDates) => setForm((f) => ({ ...f, closedDates }))} />
                    </section>

                    {schedule && editable && (
                        <section className="space-y-default" aria-labelledby="crm-booking-schedule-status-heading">
                            <div className="space-y-tight">
                                <Heading level={3} id="crm-booking-schedule-status-heading">
                                    {t('crm.settings.bookingSchedules.statusHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">
                                    {t(`crm.settings.bookingSchedules.statusBody.${schedule.status}` as Parameters<typeof t>[0])}
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-compact">
                                {schedule.status === 'ACTIVE' ? (
                                    <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => void moveTo('PAUSED')} id="crm-booking-schedule-pause">
                                        {t('crm.settings.bookingSchedules.pause')}
                                    </Button>
                                ) : (
                                    <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => void moveTo('ACTIVE')} id="crm-booking-schedule-resume">
                                        {t('crm.settings.bookingSchedules.resume')}
                                    </Button>
                                )}
                                <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => setArchiving(true)} id="crm-booking-schedule-archive">
                                    {t('crm.settings.bookingSchedules.archive')}
                                </Button>
                            </div>
                        </section>
                    )}

                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-booking-schedule-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
                        {editable ? t('crm.common.cancel') : t('crm.settings.bookingSchedules.close')}
                    </Button>
                    {editable && (
                        <Button variant="primary" onClick={() => void save()} disabled={busy !== null} loading={busy === 'save'} id="crm-booking-schedule-save">
                            {schedule ? t('crm.settings.save') : t('crm.settings.bookingSchedules.addSave')}
                        </Button>
                    )}
                </Modal.Actions>
            </Modal.Footer>
            {schedule && (
                <ArchiveScheduleDialog
                    open={archiving}
                    setOpen={setArchiving}
                    name={schedule.scheduleLabel}
                    onConfirm={() => moveTo('RETIRED')}
                />
            )}
        </Modal>
    );
}
