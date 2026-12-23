'use client';

/** The certificates about one document, newest first: the newest is open, an earlier one opens when asked for. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { benefitPath, certificateVariant, certificateWord } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitDocumentDetail, NoiMandateView } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { useHrT } from '../../use-hr-ui';
import { CertificateCard } from './CertificateCard';
import type { BenefitViewer } from './DocumentClient';

export function CertificatesSection({ doc, viewer, onChanged }: { doc: BenefitDocumentDetail; viewer: BenefitViewer; onChanged: () => void }) {
    const t = useHrT();
    const certificates = [...doc.certificates].sort((a, b) => b.sequence - a.sequence);
    const [opened, setOpened] = useState<readonly string[]>([]);
    const mandates = useTenantSWR<{ rows: readonly NoiMandateView[] }>(certificates.length > 0 ? benefitPath.mandates(doc.bookId) : null);
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-benefit-certificates-heading" id="erp-benefit-certificates">
            <div>
                <Heading level={2} id="erp-benefit-certificates-heading">
                    {t('erp.benefits.certificates.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t(`erp.benefits.certificates.annex.${doc.documentKind}`)}</p>
            </div>
            {certificates.length === 0 && <p className="text-sm text-content-muted">{t(doc.can.prepare ? 'erp.benefits.certificates.mayPrepare' : 'erp.benefits.certificates.waiting')}</p>}
            <div className="divide-y divide-border-subtle">
                {certificates.map((c, i) =>
                    i === 0 || opened.includes(c.id) ? (
                        <CertificateCard key={c.id} summary={c} viewer={viewer} mandates={mandates.data?.rows ?? null} mandatesFailed={Boolean(mandates.error)} onChanged={onChanged} />
                    ) : (
                        <div key={c.id} className="flex flex-wrap items-center justify-between gap-tight py-3 text-sm" data-certificate={c.sequence}>
                            <span className="flex flex-wrap items-center gap-tight">
                                <span className="font-medium text-content-default">{t('erp.benefits.certificates.name', { number: c.sequence, record: t(`erp.benefits.record.code.${c.recordCode}`) })}</span>
                                <StatusBadge variant={certificateVariant(c)} size="sm">
                                    {t(`erp.benefits.certificates.word.${certificateWord(c)}`)}
                                </StatusBadge>
                            </span>
                            <Button variant="ghost" size="sm" onClick={() => setOpened((ids) => [...ids, c.id])} aria-label={t('erp.benefits.certificates.showAria', { number: c.sequence })}>
                                {t('erp.benefits.certificates.show')}
                            </Button>
                        </div>
                    ),
                )}
            </div>
        </section>
    );
}
