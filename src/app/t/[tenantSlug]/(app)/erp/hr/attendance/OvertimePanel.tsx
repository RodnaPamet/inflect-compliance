'use client';

/**
 * A month's overtime against the limits of the Labour Code (Inflect Business
 * P32.3): what each person used of every limit, what was passed or has no
 * reason on record, and the answer the month waits for. Overtime that was
 * worked stays and is paid whatever was passed, and the screen says so.
 * Whoever reads payroll also finds the year: its limit, the book and the report.
 */
import { useState, type ReactNode } from 'react';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { InlineNotice } from '@/components/ui/inline-notice';
import type { PayrollBook } from '@/app-layer/usecases/erp/hr/payroll/setup';
import type { OvertimeMonthView } from '@/lib/erp/hr/labour-wire';
import type { HrAccess } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { hrTimePath } from '../_time/time-ui';
import { useHrTimeT } from '../_time/use-hr-time';
import { BookChoice } from '../declarations/BookChoice';
import { PAYROLL_PATH } from '../payroll/payroll-ui';
import { OvertimePeopleTable, overtimeStandingOf } from './OvertimePeopleTable';
import { OvertimeSheet } from './OvertimeSheet';
import { OvertimeYear } from './OvertimeYear';

export function OvertimePanel({ access, today, month, controls }: { access: HrAccess; today: string; month: string; controls: ReactNode }) {
    const t = useHrTimeT();
    const { data: books } = useTenantSWR<{ items: PayrollBook[] }>(access.payroll ? `${PAYROLL_PATH}/books` : null);
    const [chosen, setChosen] = useState<string | null>(() => (typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('book')));
    const named = books?.items.some((b) => b.id === chosen) ? chosen : null;
    const { data, error, mutate } = useTenantSWR<OvertimeMonthView>(hrTimePath.overtime(month, named));
    const [openId, setOpenId] = useState<string | null>(null);
    const enforced = data?.enforced ?? true;
    const yearHours = data?.yearHours ?? 0;
    const shown = data?.people.find((p) => p.employmentId === openId);

    return (
        <>
            <ListPageShell.Filters className="space-y-default">
                {controls}
                {books && <BookChoice books={books.items} bookId={named ?? data?.bookId ?? ''} onChange={setChosen} />}
            </ListPageShell.Filters>
            <ListPageShell.Body>
                <div className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto" data-testid="hr-overtime">
                    <InlineNotice variant="info" id="hr-overtime-kept">
                        {t(enforced ? 'erp.labourLimits.kept' : 'erp.labourLimits.keptBefore')}
                    </InlineNotice>
                    {error && !data && <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>}
                    {!error && !data && <p className="text-sm text-content-muted">{t('erp.hrTime.common.reading')}</p>}
                    {data && (
                        <OvertimePeopleTable people={data.people} enforced={enforced} onOpen={setOpenId} />
                    )}
                    {data && access.payroll && <OvertimeYear key={data.bookId} bookId={data.bookId} month={month} today={today} yearHours={yearHours} onLimitChanged={() => void mutate()} />}
                </div>
            </ListPageShell.Body>
            {shown && (
                <OvertimeSheet person={shown} month={month} enforced={enforced} standing={overtimeStandingOf(shown, enforced)} onReread={() => void mutate()} onClose={() => setOpenId(null)} />
            )}
        </>
    );
}
