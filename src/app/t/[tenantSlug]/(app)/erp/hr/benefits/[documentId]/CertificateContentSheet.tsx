'use client';

/** What the certificate says, item by item as on the paper form. The read goes on record. */
import { useLocale } from 'next-intl';
import { Sheet } from '@/components/ui/sheet';
import { benefitPath } from '@/lib/erp/benefits/benefits-ui';
import { sheetRows } from '@/lib/erp/benefits/sheet';
import type { BenefitCertificateContent } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts } from '../../Facts';
import { useHrT } from '../../use-hr-ui';

export function CertificateContentSheet({ certificateId, sequence, onClose }: { certificateId: string; sequence: number; onClose: () => void }) {
    const t = useHrT();
    const locale = useLocale() === 'bg' ? 'bg' : 'en';
    // Every read is on record: a glance at another tab must not make another.
    const { data, error } = useTenantSWR<BenefitCertificateContent>(benefitPath.certificateStep(certificateId, 'content'), { revalidateOnFocus: false, revalidateOnReconnect: false });
    const title = t('erp.benefits.content.title', { number: sequence });
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.benefits.content.description')} />
            <Sheet.Body>
                {data ? (
                    <Facts wide items={sheetRows(data.content, data.recordCode, locale).map((r) => ({ label: r.item ? t('erp.benefits.content.item', { item: r.item, label: r.label }) : r.label, value: r.value || t('erp.hr.common.none') }))} />
                ) : (
                    <p className="text-sm text-content-muted" role="status">
                        {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
                    </p>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
