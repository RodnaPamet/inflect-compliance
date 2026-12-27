'use client';
/**
 * A person's own zone and quiet hours for task reminders (Inflect Business
 * P05.3). Shown on the notifications page where the person reads a module's
 * tasks, and in an audit firm, whose My day counts "today" in this zone; there
 * no reminder comes, so only the zone is offered. The server says which. Europe/Sofia until they
 * choose another; no quiet hours until they set some. Each change is saved
 * as it is made, and the person's waiting reminders are re-timed with it.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { cardVariants } from '@/components/ui/card';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';

interface QuietHours {
    startMinute: number;
    endMinute: number;
}

interface View {
    available: boolean;
    remindersApply: boolean;
    timeZone: string;
    defaultTimeZone: string;
    quietHours: QuietHours | null;
}

/** Quiet hours when the person first turns them on. */
const DEFAULT_QUIET_HOURS: QuietHours = { startMinute: 22 * 60, endMinute: 7 * 60 };
/** Quiet hours start and end on the half hour. */
const STEP_MINUTES = 30;

function isView(b: unknown): b is View {
    if (!b || typeof b !== 'object') return false;
    const v = b as View;
    return typeof v.available === 'boolean' && typeof v.remindersApply === 'boolean' && typeof v.timeZone === 'string' && typeof v.defaultTimeZone === 'string';
}

export function minuteLabel(minute: number): string {
    return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/** Every zone this browser knows, the person's current one first. */
function zoneOptions(current: string, fallback: string): ComboboxOption[] {
    const supported =
        typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [current, fallback];
    const zones = [...new Set([current, fallback, ...supported])].filter((z) => z.includes('/') || z === 'UTC');
    return zones.map((zone) => ({ value: zone, label: zone, first: zone === current }));
}

const TIME_OPTIONS: ComboboxOption[] = Array.from({ length: (24 * 60) / STEP_MINUTES }, (_, i) => {
    const minute = i * STEP_MINUTES;
    return { value: String(minute), label: minuteLabel(minute) };
});

export function TaskReminderSettings({ url }: { url: string }) {
    const t = useTranslations('notifications.taskReminders');
    const [view, setView] = useState<View | null>(null);
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let live = true;
        fetch(url)
            .then((r) => (r.ok ? r.json() : null))
            .then((b) => { if (live && isView(b)) setView(b); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [url]);

    const zones = useMemo(
        () => (view ? zoneOptions(view.timeZone, view.defaultTimeZone) : []),
        [view],
    );

    if (!view?.available) return null;

    async function save(next: { timeZone: string; quietHours: QuietHours | null }) {
        setBusy(true);
        setFailed(false);
        try {
            const res = await fetch(url, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(next),
            });
            const body: unknown = await res.json().catch(() => null);
            if (!res.ok || !isView(body)) throw new Error(String(res.status));
            setView(body);
        } catch {
            setFailed(true);
        } finally {
            setBusy(false);
        }
    }

    const quiet = view.quietHours;
    const reminders = view.remindersApply;
    const timeOf = (minute: number) => TIME_OPTIONS.find((o) => o.value === String(minute)) ?? { value: String(minute), label: minuteLabel(minute) };

    return (
        <section className={cn(cardVariants({ density: 'compact' }), 'space-y-default')} aria-labelledby="task-reminders-title">
            <div className="space-y-tight">
                <Heading level={3} id="task-reminders-title">{t(reminders ? 'title' : 'myDayTitle')}</Heading>
                <p className="text-xs text-content-muted">{t(reminders ? 'hint' : 'myDayHint')}</p>
            </div>
            <FormField label={t('timeZone')} description={t(reminders ? 'timeZoneHint' : 'myDayZoneHint', { zone: view.defaultTimeZone })}>
                <Combobox
                    id="task-reminders-time-zone"
                    selected={zones.find((o) => o.value === view.timeZone) ?? null}
                    setSelected={(opt) => {
                        if (opt && opt.value !== view.timeZone) void save({ timeZone: opt.value, quietHours: quiet });
                    }}
                    options={zones}
                    searchPlaceholder={t('searchTimeZone')}
                    matchTriggerWidth
                    buttonProps={{ className: 'w-full sm:w-80', disabled: busy }}
                />
            </FormField>
            {reminders && <div className="space-y-tight">
                <div className="flex flex-wrap items-center gap-compact">
                    <Switch
                        id="task-reminders-quiet"
                        checked={quiet !== null}
                        disabled={busy}
                        onCheckedChange={(on) => void save({ timeZone: view.timeZone, quietHours: on ? DEFAULT_QUIET_HOURS : null })}
                        aria-describedby="task-reminders-quiet-hint"
                    />
                    <Label htmlFor="task-reminders-quiet" className="min-w-0 text-content-default">
                        {t(quiet ? 'quietOn' : 'quietOff')}
                    </Label>
                </div>
                <p id="task-reminders-quiet-hint" className="text-xs text-content-muted">{t('quietHint')}</p>
                {quiet && (
                    <div className="flex flex-wrap items-end gap-compact">
                        <FormField label={t('quietFrom')}>
                            <Combobox
                                hideSearch
                                id="task-reminders-quiet-start"
                                selected={timeOf(quiet.startMinute)}
                                setSelected={(opt) => {
                                    const start = Number(opt?.value);
                                    if (opt && start !== quiet.endMinute && start !== quiet.startMinute) {
                                        void save({ timeZone: view.timeZone, quietHours: { startMinute: start, endMinute: quiet.endMinute } });
                                    }
                                }}
                                options={TIME_OPTIONS}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-28', disabled: busy }}
                            />
                        </FormField>
                        <FormField label={t('quietUntil')}>
                            <Combobox
                                hideSearch
                                id="task-reminders-quiet-end"
                                selected={timeOf(quiet.endMinute)}
                                setSelected={(opt) => {
                                    const end = Number(opt?.value);
                                    if (opt && end !== quiet.startMinute && end !== quiet.endMinute) {
                                        void save({ timeZone: view.timeZone, quietHours: { startMinute: quiet.startMinute, endMinute: end } });
                                    }
                                }}
                                options={TIME_OPTIONS}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-28', disabled: busy }}
                            />
                        </FormField>
                    </div>
                )}
            </div>}
            {failed && (
                <InlineNotice variant="error" icon={null}>
                    {t('saveFailed')}
                </InlineNotice>
            )}
        </section>
    );
}
