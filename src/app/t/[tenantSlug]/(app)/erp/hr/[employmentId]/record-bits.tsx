'use client';

/** What every list of a person's payroll records shows: that it is being read, and who recorded a row on what ground (Inflect Business P23). */
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrT } from '../use-hr-ui';

export function ReadState({ data, error }: { data: unknown; error: unknown }) {
    const t = useHrT();
    if (data) return null;
    return error ? <InlineNotice variant="error">{t('erp.hr.common.loadFailed')}</InlineNotice> : <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>;
}

export function Recorded({ name, at, reference }: { name: string | null; at: string; reference: string }) {
    const t = useHrT();
    return (
        <span className="block break-words text-xs text-content-muted">
            {t('erp.payroll.common.recorded', { name: name ?? t('erp.payroll.common.unknownPerson'), day: formatDate(at), reference })}
        </span>
    );
}
