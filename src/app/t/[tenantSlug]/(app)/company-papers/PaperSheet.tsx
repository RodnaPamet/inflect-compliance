'use client';

/**
 * One company paper beside the list: what to do, what to attach, where it comes
 * from and how surely that was read, when it comes back and who set that, and
 * every round so far. The work is done on the task, which it links to.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { formatDate } from '@inflect/ui/lib/format-date';

import type { CompanyPaperView, CompanyPapersView, PaperRoundView } from '@/app-layer/usecases/company-papers';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { companyPaper } from '@/lib/company-papers/catalogue';
import type { PaperStanding } from '@/lib/company-papers/standing';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { StandingModal } from './StandingModal';
import { PAPER_STATE_VARIANT } from './company-papers-ui';

export function PaperSheet({
    paper,
    can,
    today,
    onClose,
    onChanged,
    onOpenTask,
}: {
    paper: CompanyPaperView;
    can: CompanyPapersView['can'];
    today: string;
    onClose: () => void;
    onChanged: (notice: string) => void | Promise<void>;
    /** Open a task for a paper that has none. */
    onOpenTask: () => void;
}) {
    const t = useTranslations('companyPapers');
    const tenantHref = useTenantHref();
    const [moving, setMoving] = useState<PaperStanding | null>(null);
    const listed = companyPaper(paper.paper);
    const title = t(`papers.${paper.paper}.title`);
    const why = paper.belowPeople !== null ? t('belowPeople', { count: paper.belowPeople }) : paper.reason;
    const excused = paper.standing === 'NOT_APPLICABLE';

    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t(`groups.${paper.group}`)} />
            <Sheet.Body>
                <div className="space-y-section" id="company-paper-sheet">
                    <section className="space-y-compact">
                        <div className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={PAPER_STATE_VARIANT[paper.state]} size="sm">
                                {t(`states.${paper.state}`)}
                            </StatusBadge>
                            {paper.open?.dueOn && (
                                <span className="text-sm text-content-muted">
                                    {t(excused ? 'sheet.checkAgain' : 'sheet.currentDue', { date: formatDate(paper.open.dueOn) })}
                                </span>
                            )}
                        </div>
                        {excused && why && <p className="text-sm text-content-default">{why}</p>}
                        <div className="flex flex-wrap gap-tight">
                            {paper.open ? (
                                <>
                                    <Link href={tenantHref(`/tasks/${paper.open.taskId}`)} className={buttonVariants({ variant: 'primary', size: 'sm' })} id="company-paper-open-task">
                                        {t('sheet.openTask')}
                                    </Link>
                                    {can.change && (
                                        <Button variant="secondary" size="sm" onClick={() => setMoving(excused ? 'APPLIES' : 'NOT_APPLICABLE')} id="company-paper-standing">
                                            {t(excused ? 'standing.markApplies' : 'standing.markNot')}
                                        </Button>
                                    )}
                                </>
                            ) : (
                                can.start && (
                                    <Button variant="secondary" size="sm" onClick={onOpenTask} id="company-paper-open-round">
                                        {t('sheet.openPaper')}
                                    </Button>
                                )
                            )}
                        </div>
                    </section>

                    <section className="space-y-tight">
                        <Heading level={3}>{t('sheet.what')}</Heading>
                        <p className="text-sm text-content-default">{t(`papers.${paper.paper}.what`)}</p>
                    </section>

                    <section className="space-y-tight">
                        <Heading level={3}>{t('sheet.evidence')}</Heading>
                        <p className="text-sm text-content-default">{t(`papers.${paper.paper}.evidence`)}</p>
                        <p className="text-sm text-content-muted">{t('sheet.keepOut')}</p>
                    </section>

                    {listed && (
                        <>
                            <section className="space-y-tight">
                                <Heading level={3}>{t('sheet.renewal')}</Heading>
                                <p className="text-sm text-content-default">
                                    {t(listed.renewBasis === 'LAW' ? 'sheet.renewLaw' : 'sheet.renewSuggested', { months: listed.renewMonths })}
                                </p>
                            </section>
                            <section className="space-y-tight">
                                <Heading level={3}>{t('sheet.sources')}</Heading>
                                <ul className="space-y-compact">
                                    {listed.sources.map((s) => (
                                        <li key={s.act} className="text-sm">
                                            <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-content-info underline">
                                                {s.act}
                                            </a>
                                            <span className="block text-content-muted">
                                                {t('sheet.readOn', { grade: t(`grades.${s.grade}`), date: formatDate(s.readOn) })}
                                                {s.gazette && `, ${t('sheet.gazette', { gazette: s.gazette })}`}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        </>
                    )}

                    <History rounds={paper.rounds} />
                    <p className="text-sm text-content-muted">{t('notProof')}</p>
                </div>
            </Sheet.Body>
            {moving && paper.open && (
                <StandingModal
                    paper={paper.paper}
                    taskId={paper.open.taskId}
                    to={moving}
                    today={today}
                    onClose={() => setMoving(null)}
                    onSaved={async () => {
                        setMoving(null);
                        await onChanged(t('standing.saved'));
                    }}
                />
            )}
        </Sheet>
    );
}

/** The rounds that are over, newest first: the day, whether it was late, and what was attached. */
function History({ rounds }: { rounds: PaperRoundView[] }) {
    const t = useTranslations('companyPapers');
    const tenantHref = useTenantHref();
    const over = rounds.filter((r) => r.doneOn !== null || r.status === 'CANCELED');
    return (
        <section className="space-y-tight">
            <Heading level={3}>{t('sheet.history')}</Heading>
            {over.length === 0 ? (
                <p className="text-sm text-content-muted">{t('sheet.nothingBefore')}</p>
            ) : (
                <ul className="space-y-tight">
                    {over.map((r) => {
                        const date = r.doneOn ? formatDate(r.doneOn) : '';
                        const text =
                            r.doneOn === null
                                ? t('sheet.cancelled')
                                : r.evidence === null
                                  ? t('doneHidden', { date })
                                  : r.evidence === 0
                                    ? t('doneNoEvidence', { date })
                                    : t('doneWithEvidence', { date, count: r.evidence });
                        const late = r.doneOn !== null && r.dueOn !== null && r.doneOn > r.dueOn;
                        return (
                            <li key={r.taskId} className="flex flex-wrap items-center gap-tight text-sm">
                                <Link href={tenantHref(`/tasks/${r.taskId}`)} className="text-content-info underline">
                                    {r.key ?? r.round}
                                </Link>
                                <span className={r.evidence === 0 && r.doneOn ? 'text-content-warning' : 'text-content-default'}>{text}</span>
                                {late && (
                                    <StatusBadge variant="warning" size="sm">
                                        {t('sheet.late')}
                                    </StatusBadge>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
