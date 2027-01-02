'use client';

/** НОИ's file of an approved certificate, for the signer the mandate names. Every look at it goes on record. */
import { InlineNotice } from '@/components/ui/inline-notice';
import { benefitPath } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitCertificateView, CertificateFileState } from '@/lib/erp/benefits/wire';
import { missingIn, problemsIn } from '@/lib/erp/official/official-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { OfficialFiles } from '../../OfficialFiles';
import { useHrT } from '../../use-hr-ui';

export function CertificateFilePanel({ certificate: c }: { certificate: BenefitCertificateView }) {
    const t = useHrT();
    const path = benefitPath.certificateStep(c.id, 'file');
    const { data, error, mutate } = useTenantSWR<CertificateFileState>(path, { revalidateOnFocus: false, revalidateOnReconnect: false });
    if (!data) return <p className="text-sm text-content-muted" role="status">{t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}</p>;
    // What was answered is what was filed: nothing else is written for it.
    const answered = c.result !== 'PENDING';
    const needs = answered ? [] : [
        ...missingIn({ fields: data.missing }).map((f) => t(`erp.official.field.${f}`)),
        ...problemsIn({ problems: data.problems }).map((p) => t('erp.official.problem', { field: t(`erp.benefits.file.field.${p.field}`), what: t(`erp.official.code.${p.code}`) })),
    ];
    return (
        <div className="space-y-compact">
            {data.preparedBefore && !answered && (
                <InlineNotice variant="warning" id={`erp-benefit-file-before-${c.sequence}`}>
                    {t('erp.benefits.file.preparedBefore')}
                </InlineNotice>
            )}
            {needs.length > 0 && (
                <InlineNotice variant="warning" id={`erp-benefit-file-needs-${c.sequence}`} title={t('erp.benefits.file.needsTitle')}>
                    <ul className="list-disc space-y-tight pl-5">
                        {needs.map((n) => <li key={n}>{n}</li>)}
                    </ul>
                </InlineNotice>
            )}
            <OfficialFiles
                id={`erp-benefit-file-${c.sequence}`}
                level={3}
                settled={answered}
                files={data.files}
                program="NOI"
                choices={answered || data.preparedBefore || needs.length > 0 ? [] : [{ key: `noi-${c.sequence}`, label: t(`erp.benefits.file.write.${c.annex}`), path, body: {} }]}
                onWritten={() => void mutate()}
            />
        </div>
    );
}
