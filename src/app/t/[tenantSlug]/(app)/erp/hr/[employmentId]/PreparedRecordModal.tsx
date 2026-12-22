'use client';

/**
 * The record a person types into НАП's portal (Inflect Business P22.2). It
 * holds the person's identifier and pay, so it is read only here, only when it
 * is opened, and only by somebody who may read pay.
 */
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import type { RegisterRecord } from '@/lib/erp/hr/register-record';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts, type Fact } from '../Facts';
import { hoursOfMinutes } from '../hr-ui';
import { useHrT, type HrTranslate } from '../use-hr-ui';

/** The record, wherever the answer carries it: whole, or as the text it was prepared as. */
export function preparedRecordOf(body: unknown): RegisterRecord | null {
    if (typeof body === 'string') {
        try {
            return preparedRecordOf(JSON.parse(body));
        } catch {
            return null;
        }
    }
    if (!body || typeof body !== 'object') return null;
    const { person, employer, record, payload } = body as { person?: unknown; employer?: unknown; record?: unknown; payload?: unknown };
    if (person && employer) return body as RegisterRecord;
    return preparedRecordOf(record ?? payload);
}

function factsOf(t: HrTranslate, r: RegisterRecord): Fact[] {
    const c = r.contract;
    return [
        { label: t('erp.hr.record.employer'), value: r.employer.legalName },
        { label: t('erp.hr.record.employerNumber'), value: r.employer.taxpayerId },
        { label: t('erp.hr.field.statutoryName'), value: r.person.statutoryName },
        { label: t(`erp.hr.identifierKind.${r.person.identifierKind}`), value: r.person.personalIdentifier },
        { label: t('erp.hr.record.employmentNumber'), value: r.employmentNumber },
        { label: t('erp.hr.field.occurredOn'), value: formatDate(r.occurredOn) },
        { label: t('erp.hr.field.effectiveOn'), value: formatDate(r.effectiveOn) },
        ...(c
            ? [
                  { label: t('erp.hr.field.signedOn'), value: formatDate(c.signedOn) },
                  { label: t('erp.hr.field.positionTitle'), value: c.positionTitle },
                  { label: t('erp.hr.field.occupationCode'), value: c.occupationCode },
                  { label: t('erp.hr.field.contractBasis'), value: t(`erp.hr.basis.${c.contractBasis}`) },
                  ...(c.termEndsOn ? [{ label: t('erp.hr.field.termEndsOn'), value: formatDate(c.termEndsOn) }] : []),
                  { label: t('erp.hr.field.dailyHours'), value: hoursOfMinutes(c.dailyMinutes) },
                  { label: t('erp.hr.pay.salary'), value: `${c.baseSalary} ${c.salaryCurrency}` },
              ]
            : []),
        ...(r.terminationGround ? [{ label: t('erp.hr.field.terminationGround'), value: t(`erp.hr.ground.${r.terminationGround}`) }] : []),
        ...(r.answersProtocol ? [{ label: t('erp.hr.record.answersProtocol'), value: r.answersProtocol }] : []),
    ];
}

export function PreparedRecordModal({ submissionId, onClose }: { submissionId: string; onClose: () => void }) {
    const t = useHrT();
    const read = useTenantSWR<unknown>(`/erp/hr/submissions/${submissionId}/payload`, { revalidateOnFocus: false });
    const record = preparedRecordOf(read.data);
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next) onClose();
            }}
            title={t('erp.hr.record.title')}
            description={t('erp.hr.record.description')}
            size="lg"
        >
            <Modal.Header title={t('erp.hr.record.title')} description={t('erp.hr.record.description')} />
            <Modal.Body>
                <div className="space-y-default" id="erp-hr-record">
                    {record && <Facts items={factsOf(t, record)} />}
                    {!record && read.isLoading && <p className="text-sm text-content-muted">{t('erp.hr.common.loading')}</p>}
                    {!record && !read.isLoading && <InlineNotice variant="error">{t('erp.hr.record.failed')}</InlineNotice>}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose}>
                        {t('erp.hr.common.close')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
