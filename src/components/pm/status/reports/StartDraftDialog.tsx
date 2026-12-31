'use client';

/**
 * Start a status report's draft on a period (Islestone module 7.4b): the dates the
 * definition proposes, or others up to a year long. The server reads the figures
 * and answers the draft, whose page opens. A period that already has a report is
 * refused with the server's sentence.
 */
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { DateRangePicker } from '@/components/ui/date-picker/date-range-picker';
import { addUtcDays, parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import type { DateRangeValue } from '@/components/ui/date-picker/types';
import { FormField } from '@/components/ui/form-field';
import { ANALYTICS_MAX_DAYS } from '@/lib/pm/analytics/types';
import { statusReportPath, type StatusReportDefinitionData, type StatusReportPeriod } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';

import { reportRefusal, useDefinitionWrites } from './use-status-reports';

export function StartDraftDialog({ project, definition, today, onClose }: { project: { id: string; key: string }; definition: StatusReportDefinitionData; today: string; onClose: () => void }) {
    const t = useTranslations('modules.pm.statusReports');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const writes = useDefinitionWrites(project.id);
    const [period, setPeriod] = useState<StatusReportPeriod>(definition.next);
    const range = useMemo<DateRangeValue>(() => ({ from: parseYMD(period.from), to: parseYMD(period.to) }), [period]);
    const ahead = period.from > today;
    const tooLong = addUtcDays(range.from!, ANALYTICS_MAX_DAYS) <= range.to!;

    const submit = async (): Promise<string | null> => {
        try {
            const draft = await writes.draft(definition, period);
            router.push(tenantHref(statusReportPath(project.key, draft.id)));
            return null;
        } catch (err) {
            return reportRefusal(err, t('failed'));
        }
    };
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('start.title', { name: definition.name })}
            description={t('start.description')}
            submitLabel={t('start.submit')}
            submitDisabled={ahead || tooLong}
            onSubmit={submit}
        >
            <FormField label={t('start.period')} error={ahead ? t('start.ahead', { date: formatDate(period.from) }) : tooLong ? t('start.tooLong', { max: ANALYTICS_MAX_DAYS }) : undefined}>
                <DateRangePicker id="pm-status-report-period" value={range} onChange={({ from, to }) => from && to && setPeriod({ from: toYMD(from)!, to: toYMD(to)! })} clearable={false} align="start" />
            </FormField>
        </SettingsFormModal>
    );
}
