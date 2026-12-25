'use client';

/** One person's record as the form lists it, field by field, in the reader's language (Inflect Business P24). Opening it is on record. */
import { StatusBadge } from '@/components/ui/status-badge';
import { Sheet } from '@/components/ui/sheet';
import type { readDeclarationRecord } from '@/app-layer/usecases/erp/hr/declarations/views';
import { declarationRecordPath, FILED_RESULT_VARIANT } from '@/lib/erp/declarations/declarations-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Facts } from '../../Facts';
import { useDeclarationWords } from '../use-declarations';
import { CodesText } from './CodesText';

type RecordView = Awaited<ReturnType<typeof readDeclarationRecord>>;

export function RecordSheet({ declarationId, recordId, onClose }: { declarationId: string; recordId: string; onClose: () => void }) {
    const { t, person } = useDeclarationWords();
    const { data: r, error } = useTenantSWR<RecordView>(declarationRecordPath(declarationId, recordId), { keepPreviousData: false, revalidateOnFocus: false, revalidateOnReconnect: false });
    const title = r ? person(r) : t('erp.declarations.records.one');
    return (
        <Sheet open onOpenChange={(next) => !next && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={r ? t('erp.declarations.records.subtitle', { code: t(`erp.declarations.records.codeOf.${r.code}`), number: r.employmentNumber }) : undefined} />
            <Sheet.Body>
                {!r && (
                    <p className="text-sm text-content-muted" role="status">
                        {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
                    </p>
                )}
                {r && (
                    <div className="space-y-section" id="erp-declaration-record">
                        <Facts
                            items={[
                                {
                                    label: t('erp.declarations.answer'),
                                    value: (
                                        <StatusBadge variant={FILED_RESULT_VARIANT[r.result]} size="sm">
                                            {t(`erp.declarations.result.${r.result}`)}
                                        </StatusBadge>
                                    ),
                                },
                                { label: t('erp.filings.attempt.codes'), value: <CodesText refused={r.result === 'REJECTED'} codes={r.resultCodes} /> },
                                ...(r.acceptedReference ? [{ label: t('erp.declarations.records.acceptedUnder'), value: r.acceptedReference }] : []),
                            ]}
                        />
                        <Facts items={r.fields.map((f) => ({ label: f.item ? t('erp.declarations.records.field', { item: f.item, label: f.label }) : f.label, value: f.value || t('erp.hr.common.none') }))} />
                    </div>
                )}
            </Sheet.Body>
        </Sheet>
    );
}
