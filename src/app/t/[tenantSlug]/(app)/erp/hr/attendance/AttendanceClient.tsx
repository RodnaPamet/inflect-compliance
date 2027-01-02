'use client';

/**
 * The attendance page's frame (Inflect Business P22.3): one month, seen as
 * its shifts, its absences, its overtime or the month for payroll. The view and the month
 * live in the URL; each view reads its own records and offers its own acts.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { PageHeader } from '@/components/layout/PageHeader';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { EmploymentRow, HrAccess, HrPage } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { MonthNavigator } from '../_time/TimeBits';
import { ATTENDANCE_VIEWS, attendanceViewOf, hrTimePath, monthOf, type AttendanceView } from '../_time/time-ui';
import { useEmploymentLabel, useHrTimeT } from '../_time/use-hr-time';
import { AbsencesPanel } from './AbsencesPanel';
import { MonthsPanel } from './MonthsPanel';
import { OvertimePanel } from './OvertimePanel';
import { ShiftsPanel } from './ShiftsPanel';

interface Location {
    view: AttendanceView;
    month: string;
}

/** Leaves the filters' own parameters alone while the view stays; another view has other filters. */
function writeLocation(next: Location, today: string, viewChanged: boolean): void {
    const url = new URL(window.location.href);
    if (viewChanged) url.search = '';
    if (next.view === 'shifts') url.searchParams.delete('view');
    else url.searchParams.set('view', next.view);
    if (next.month === today.slice(0, 7)) url.searchParams.delete('month');
    else url.searchParams.set('month', next.month);
    // Without the router's own state, so that it hears of it: the next view's filters are read from its address.
    window.history.replaceState(null, '', url.toString());
}

interface Props {
    access: HrAccess;
    today: string;
    initialLocation: Location;
    /** The filters in the URL the page was opened with. */
    initialFilters?: Record<string, string>;
}

export function AttendanceClient({ access, today, initialLocation, initialFilters }: Props) {
    const t = useHrTimeT();
    const label = useEmploymentLabel();
    const [location, setLocation] = useState(initialLocation);
    const { data: people } = useTenantSWR<HrPage<EmploymentRow>>(hrTimePath.employments({ limit: 100 }));
    const personOptions = useMemo(() => (people?.items ?? []).map((row) => ({ value: row.id, label: label(row) })), [people, label]);

    useEffect(() => {
        const sync = () => {
            const params = new URLSearchParams(window.location.search);
            setLocation({ view: attendanceViewOf(params.get('view')), month: monthOf(params.get('month'), today) });
        };
        window.addEventListener('popstate', sync);
        return () => window.removeEventListener('popstate', sync);
    }, [today]);

    const go = useCallback(
        (change: Partial<Location>) => {
            const next = { ...location, ...change };
            writeLocation(next, today, next.view !== location.view);
            setLocation(next);
        },
        [location, today],
    );

    const controls = (
        <div className="flex flex-wrap items-center justify-between gap-compact">
            <ToggleGroup
                size="sm"
                ariaLabel={t('erp.hrTime.attendance.viewLabel')}
                selected={location.view}
                selectAction={(value) => go({ view: attendanceViewOf(value) })}
                options={ATTENDANCE_VIEWS.map((value) => ({ value, id: `hr-attendance-view-${value}`, label: t(`erp.hrTime.attendance.view.${value}`) }))}
            />
            <MonthNavigator month={location.month} onChange={(month) => go({ month })} />
        </div>
    );
    const shared = { access, today, month: location.month, controls };

    return (
        <ListPageShell>
            <ListPageShell.Header>
                <PageHeader title={t('erp.hrTime.attendance.title')} description={t('erp.hrTime.attendance.description')} data-testid="entity-list-header" />
            </ListPageShell.Header>
            {location.view === 'shifts' && <ShiftsPanel {...shared} personOptions={personOptions} initialFilters={initialFilters} />}
            {location.view === 'absences' && <AbsencesPanel {...shared} personOptions={personOptions} initialFilters={initialFilters} />}
            {location.view === 'overtime' && <OvertimePanel key={location.month} {...shared} />}
            {location.view === 'months' && <MonthsPanel {...shared} onMonth={(month) => go({ month })} />}
        </ListPageShell>
    );
}
