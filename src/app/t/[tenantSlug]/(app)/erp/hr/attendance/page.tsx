import { getTranslations } from 'next-intl/server';
import { getTenantCtx } from '@/app-layer/context';
import { readHrAccess } from '@/app-layer/usecases/erp/hr/access';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { localDateOf } from '@/lib/tasks/deadline';
import { attendanceViewOf, HR_TIME_ZONE, monthOf } from '../_time/time-ui';
import { AttendanceClient } from './AttendanceClient';
import { SHIFT_FILTER_KEYS } from './filter-defs';

export const dynamic = 'force-dynamic';

/**
 * Attendance (Inflect Business P22.3): a month's shifts, its absences, and
 * the month itself once it is ready for payroll. The page passes what the
 * reader may do; the records are read through the API.
 */
export default async function ErpAttendancePage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const [{ tenantSlug }, query] = await Promise.all([params, searchParams]);
    const access = await readHrAccess(await getTenantCtx({ tenantSlug }));
    if (!access.view) {
        const t = await getTranslations('modules');
        return <ForbiddenPage message={t('erp.hrTime.attendance.forbidden')} />;
    }
    const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
    const initialFilters: Record<string, string> = {};
    for (const key of SHIFT_FILTER_KEYS) {
        const value = first(query[key]);
        if (value) initialFilters[key] = value;
    }
    const today = localDateOf(new Date(), HR_TIME_ZONE);
    return (
        <AttendanceClient
            access={access}
            today={today}
            initialLocation={{ view: attendanceViewOf(first(query.view)), month: monthOf(first(query.month), today) }}
            initialFilters={initialFilters}
        />
    );
}
