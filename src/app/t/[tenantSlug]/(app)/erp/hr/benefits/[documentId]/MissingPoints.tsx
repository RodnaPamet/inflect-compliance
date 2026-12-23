'use client';

/** What keeps the certificate from being prepared, each with the place to put it right, and what to look at before going on. */
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { PROBLEM_FIX } from '@/lib/erp/benefits/benefits-ui';
import type { CertificateProblem } from '@/lib/erp/benefits/certificates';
import type { BenefitDocumentDetail } from '@/lib/erp/benefits/wire';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useHrT } from '../../use-hr-ui';
import type { DocumentAct } from './DocumentClient';

export function MissingPoints({ doc, mayManage, onAct }: { doc: BenefitDocumentDetail; mayManage: boolean; onAct: (act: DocumentAct) => void }) {
    const t = useHrT();
    // A document taken back is only deleted at НОИ: what its records lack no longer matters.
    if (doc.state === 'CLOSED' || doc.next.code === 'DELETE') return null;
    return (
        <>
            {doc.problems.length > 0 && (
                <InlineNotice variant="warning" id="erp-benefit-missing" title={t('erp.benefits.missing.title')}>
                    <ul className="space-y-compact">
                        {doc.problems.map((p) => (
                            <li key={p} className="flex flex-wrap items-center justify-between gap-tight" data-problem={p}>
                                <span className="min-w-0">{t(`erp.benefits.problem.${p}`)}</span>
                                {mayManage && <Fix problem={p} doc={doc} onAct={onAct} />}
                            </li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
            {doc.absencesToLink.length > 0 && doc.can.change && (
                <InlineNotice variant="info" id="erp-benefit-to-link" title={t('erp.benefits.absence.toLinkTitle')}>
                    {t('erp.benefits.absence.toLink', {
                        days: doc.absencesToLink.map((a) => t('erp.benefits.absence.option', { from: formatDate(a.from), to: formatDate(a.to) })).join('; '),
                    })}
                </InlineNotice>
            )}
            {doc.warnings.length > 0 && (
                <InlineNotice variant="info" id="erp-benefit-warnings" title={t('erp.benefits.warnings.title')}>
                    <ul className="space-y-tight">
                        {doc.warnings.map((w) => (
                            <li key={w}>{t(`erp.benefits.warning.${w}`)}</li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
        </>
    );
}

function Fix({ problem, doc, onAct }: { problem: CertificateProblem; doc: BenefitDocumentDetail; onAct: (act: DocumentAct) => void }) {
    const t = useHrT();
    const tenantHref = useTenantHref();
    const place = PROBLEM_FIX[problem];
    const label = t(`erp.benefits.fix.${place}`);
    if (place === 'DOCUMENT' || place === 'DETAILS' || place === 'PREPARE') {
        const act = place === 'DOCUMENT' ? 'change' : place === 'DETAILS' ? 'details' : 'prepare';
        // Said while preparing, and preparing waits for the other points.
        if ((act === 'change' && !doc.can.change) || (act === 'prepare' && !doc.can.prepare)) return null;
        return (
            <Button variant="secondary" size="sm" onClick={() => onAct(act)}>
                {label}
            </Button>
        );
    }
    const href =
        place === 'ABSENCE' ? '/erp/hr/attendance?view=absences' : `/erp/hr/${doc.person.employmentId}?tab=${place === 'IDENTITY' ? 'overview' : 'contracts'}`;
    return (
        <Link href={tenantHref(href)} prefetch={false} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            {label}
        </Link>
    );
}
