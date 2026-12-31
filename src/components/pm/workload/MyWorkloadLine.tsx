'use client';

/**
 * My Work's one line of the person's load (Islestone module A21c; Islestone's
 * `components/workload/MyWorkloadLine.tsx`, sub-phase 3.5, same licensor; its
 * owner decision 300): "This week 34h of 40h · next week over by 6h", linking
 * to the Workload page filtered to them, read through the workload route for
 * the caller's two weeks. Hidden when they have no counted work in either
 * week, and while it is read. Offered only to a holder of `pm_workload.view`,
 * which the server decides.
 */
import { useTranslations } from 'next-intl';

import Link from '@/components/pm/links';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useHoursText } from './use-hours-text';
import { useWorkload } from './use-workload';
import { workloadLine, workloadRows } from './workload-model';

const MINE = { userId: 'me' } as const;

export function MyWorkloadLine({ userId }: { userId: string }) {
    const t = useTranslations('modules.pm.workload.myWork');
    const hours = useHoursText();
    const href = useTenantHref();
    const { data } = useWorkload(null, 2, MINE);
    const row = data ? workloadRows(data, { unnamed: '', unassigned: '' }).find((r) => r.userId === userId) : undefined;
    const line = row ? workloadLine(row.cells) : null;
    if (!line) return null;
    const said = line.map(({ week, allocated, capacity, over }) =>
        over > 0 ? t(`${week}WeekOver`, { over: hours(over) }) : t(`${week}Week`, { allocated: hours(allocated), capacity: hours(capacity) }),
    );
    return (
        <p className="text-sm text-content-default" data-testid="pm-my-workload-line">
            <span className="sr-only">{t('label')} </span>
            <span className={line.some((w) => w.over > 0) ? 'text-content-error' : undefined}>{said.join(' · ')}</span>{' '}
            <Link className="text-content-emphasis underline" href={href(`/pm/workload?userId=${encodeURIComponent(userId)}`)}>
                {t('open')}
            </Link>
        </p>
    );
}
