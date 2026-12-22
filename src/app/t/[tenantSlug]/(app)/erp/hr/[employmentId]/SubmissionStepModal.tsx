'use client';

/**
 * One step of a register record (Inflect Business P22.2). ERP sends nothing to
 * НАП: a person takes the prepared record to the portal, and each step here
 * records what they did or what the register answered.
 *
 * The protocol itself stays on the person's computer: only its reference, its
 * day and its checksum are kept, and the checksum can be worked out here from
 * the file.
 */
import { useState } from 'react';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SUBMISSION_CANCEL_CODES, SUBMISSION_REFUSAL_CODES } from '@/lib/erp/hr/submissions';
import type { EmploymentEventView, SubmissionStepInput, SubmissionView } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { EMPLOYMENT_REGISTER_SERVICE, offeredActs, recordProblemsOf, type AuthorityWire, type RecordAct } from '../hr-ui';
import { useHrSend, useHrT } from '../use-hr-ui';

const SHA256 = /^[0-9a-f]{64}$/;

/** `Omit` over each step of the union, so every step keeps its own fields. */
type StepFields<T = SubmissionStepInput> = T extends unknown ? Omit<T, 'expectedVersion'> : never;

const EMPTY = {
    authorityId: '',
    portalReference: '',
    receivedOn: '',
    protocolReference: '',
    protocolOn: '',
    protocolSha256: '',
    registeredStartOn: '',
    outcomeCode: '',
    refusalDetail: '',
    employeeCopyOn: '',
};
type Draft = typeof EMPTY;

async function checksumOf(file: File): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The step as the API takes it, or the first field missing. */
function stepOf(act: Exclude<RecordAct, 'APPROVE'>, d: Draft): { input: StepFields } | { problem: keyof Draft } {
    const missing = (...keys: (keyof Draft)[]) => keys.find((k) => !d[k].trim());
    const protocol = { protocolReference: d.protocolReference.trim(), protocolOn: d.protocolOn, protocolSha256: d.protocolSha256.trim().toLowerCase() };
    switch (act) {
        case 'HAND_OFF':
            return d.authorityId ? { input: { step: act, authorityId: d.authorityId } } : { problem: 'authorityId' };
        case 'RECEIPT': {
            const problem = missing('portalReference', 'receivedOn');
            return problem ? { problem } : { input: { step: act, portalReference: d.portalReference.trim(), receivedOn: d.receivedOn } };
        }
        case 'ACCEPTED':
        case 'REJECTED': {
            const problem = missing('protocolReference', 'protocolOn') ?? (SHA256.test(protocol.protocolSha256) ? undefined : 'protocolSha256');
            if (problem) return { problem };
            if (act === 'ACCEPTED') return { input: { step: act, ...protocol, ...(d.registeredStartOn ? { registeredStartOn: d.registeredStartOn } : {}) } };
            if (!d.outcomeCode) return { problem: 'outcomeCode' };
            const refusalDetail = d.refusalDetail.trim();
            return { input: { step: act, ...protocol, outcomeCode: d.outcomeCode, ...(refusalDetail ? { refusalDetail } : {}) } };
        }
        case 'EMPLOYEE_COPY':
            return d.employeeCopyOn ? { input: { step: act, employeeCopyOn: d.employeeCopyOn } } : { problem: 'employeeCopyOn' };
        case 'CANCEL':
            return d.outcomeCode ? { input: { step: act, outcomeCode: d.outcomeCode } } : { problem: 'outcomeCode' };
        default:
            return { input: { step: act } };
    }
}

export function SubmissionStepModal({
    event,
    submission,
    act,
    handoffOpen,
    scheduledStartOn,
    onDone,
    onReread,
    onClose,
}: {
    event: EmploymentEventView;
    submission: SubmissionView;
    act: RecordAct;
    handoffOpen: boolean;
    scheduledStartOn: string;
    onDone: () => void;
    onReread: () => void;
    onClose: () => void;
}) {
    const t = useHrT();
    const send = useHrSend();
    const [draft, setDraft] = useState<Draft>({ ...EMPTY, registeredStartOn: act === 'ACCEPTED' && event.eventKind === 'HIRE' ? scheduledStartOn : '' });
    const set = (key: keyof Draft) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

    function submit(version: number | null) {
        const expectedVersion = version ?? submission.version;
        if (act === 'APPROVE') return send(`/erp/hr/submissions/${submission.id}/approval`, { expectedVersion });
        const step = stepOf(act, draft);
        if ('problem' in step) return t(`erp.hr.problem.${step.problem}`);
        return send(`/erp/hr/submissions/${submission.id}/steps`, { ...step.input, expectedVersion } satisfies SubmissionStepInput);
    }

    return (
        <HrDialog
            id="erp-hr-step"
            title={t(`erp.hr.act.${act}.title`, { attempt: submission.attempt })}
            description={t(`erp.hr.act.${act}.description`)}
            submitLabel={t(`erp.hr.act.${act}.submit`)}
            destructive={act === 'CANCEL'}
            blocked={!offeredActs(submission, handoffOpen).includes(act)}
            version={submission.version}
            send={submit}
            onDone={onDone}
            onReread={onReread}
            onClose={onClose}
            refusalExtra={(details) => <RecordProblems details={details} />}
        >
            {act === 'HAND_OFF' && <AuthorityField value={draft.authorityId} onChange={set('authorityId')} />}
            {act === 'RECEIPT' && (
                <>
                    <ReferenceField id="erp-hr-step-portal" label={t('erp.hr.field.portalReference')} value={draft.portalReference} onChange={set('portalReference')} />
                    <DayField id="erp-hr-step-received" label={t('erp.hr.field.receivedOn')} value={draft.receivedOn} onChange={set('receivedOn')} required />
                </>
            )}
            {(act === 'ACCEPTED' || act === 'REJECTED') && <ProtocolFields draft={draft} set={set} />}
            {act === 'ACCEPTED' && event.eventKind === 'HIRE' && (
                <DayField id="erp-hr-step-registered" label={t('erp.hr.field.registeredStartOn')} value={draft.registeredStartOn} onChange={set('registeredStartOn')} />
            )}
            {act === 'REJECTED' && (
                <>
                    <CodeField codes={SUBMISSION_REFUSAL_CODES} prefix="erp.hr.refusalCode" label={t('erp.hr.field.refusalCode')} value={draft.outcomeCode} onChange={set('outcomeCode')} />
                    <FormField label={t('erp.hr.field.refusalDetail')} description={t('erp.hr.field.refusalDetailHint')}>
                        <Textarea id="erp-hr-step-detail" rows={3} value={draft.refusalDetail} onChange={(e) => set('refusalDetail')(e.target.value)} maxLength={1000} />
                    </FormField>
                </>
            )}
            {act === 'EMPLOYEE_COPY' && (
                <DayField id="erp-hr-step-copy" label={t('erp.hr.field.employeeCopyOn')} value={draft.employeeCopyOn} onChange={set('employeeCopyOn')} required />
            )}
            {act === 'CANCEL' && (
                <CodeField codes={SUBMISSION_CANCEL_CODES} prefix="erp.hr.cancelCode" label={t('erp.hr.field.cancelCode')} value={draft.outcomeCode} onChange={set('outcomeCode')} />
            )}
        </HrDialog>
    );
}

/** What a check of the record found: codes with words, never a value of the record. */
export function RecordProblems({ details }: { details: Readonly<Record<string, unknown>> | null }) {
    const t = useHrT();
    const problems = recordProblemsOf(details);
    if (problems.length === 0) return null;
    return (
        <ul className="list-disc space-y-1 pl-5" id="erp-hr-record-problems">
            {problems.map((code) => (
                <li key={code}>{t(`erp.hr.recordProblem.${code}`)}</li>
            ))}
        </ul>
    );
}

function ReferenceField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
    const t = useHrT();
    return (
        <FormField label={label} description={t('erp.hr.field.referenceHint')} required>
            <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} maxLength={120} autoComplete="off" />
        </FormField>
    );
}

function ProtocolFields({ draft, set }: { draft: Draft; set: (key: keyof Draft) => (value: string) => void }) {
    const t = useHrT();
    const [unreadable, setUnreadable] = useState(false);
    return (
        <>
            <ReferenceField id="erp-hr-step-protocol" label={t('erp.hr.field.protocolReference')} value={draft.protocolReference} onChange={set('protocolReference')} />
            <DayField id="erp-hr-step-protocol-day" label={t('erp.hr.field.protocolOn')} value={draft.protocolOn} onChange={set('protocolOn')} required />
            <FormField label={t('erp.hr.field.protocolFile')} description={t('erp.hr.field.protocolFileHint')}>
                <FilePicker
                    inputId="erp-hr-step-protocol-file"
                    onFileChange={(file) => {
                        setUnreadable(false);
                        if (file) checksumOf(file).then(set('protocolSha256')).catch(() => setUnreadable(true));
                    }}
                />
            </FormField>
            {unreadable && <InlineNotice variant="warning">{t('erp.hr.field.protocolFileUnreadable')}</InlineNotice>}
            <FormField label={t('erp.hr.field.protocolSha256')} required>
                <Input
                    id="erp-hr-step-protocol-sha"
                    value={draft.protocolSha256}
                    onChange={(e) => set('protocolSha256')(e.target.value)}
                    maxLength={64}
                    autoComplete="off"
                    spellCheck={false}
                />
            </FormField>
        </>
    );
}

function CodeField({
    codes,
    prefix,
    label,
    value,
    onChange,
}: {
    codes: readonly string[];
    prefix: string;
    label: string;
    value: string;
    onChange: (v: string) => void;
}) {
    const t = useHrT();
    const options: ComboboxOption[] = codes.map((code) => ({ value: code, label: t(`${prefix}.${code}`) }));
    return (
        <FormField label={label} required>
            <Combobox
                hideSearch
                id="erp-hr-step-code"
                options={options}
                selected={options.find((o) => o.value === value) ?? null}
                setSelected={(o) => onChange(o?.value ?? '')}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}

/** Whose power of attorney or signature the record goes in under. Only one in force that covers the register. */
function AuthorityField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
    const t = useHrT();
    const read = useTenantSWR<{ items: AuthorityWire[] }>('/erp/nap-authorities');
    const options: ComboboxOption[] = (read.data?.items ?? [])
        .filter((a) => a.state === 'ACTIVE' && a.services.includes(EMPLOYMENT_REGISTER_SERVICE))
        .map((a) => ({ value: a.id, label: a.representativeRef }));
    if (read.error && !read.data) {
        return (
            <InlineNotice variant="warning" id="erp-hr-step-authority-unreadable">
                {t('erp.hr.authority.unreadable')}
            </InlineNotice>
        );
    }
    if (read.data && options.length === 0) {
        return (
            <InlineNotice variant="warning" id="erp-hr-step-authority-none">
                {t('erp.hr.authority.none')}
            </InlineNotice>
        );
    }
    return (
        <FormField label={t('erp.hr.field.authority')} description={t('erp.hr.authority.hint')} required>
            <Combobox
                hideSearch
                id="erp-hr-step-authority"
                options={options}
                selected={options.find((o) => o.value === value) ?? null}
                setSelected={(o) => onChange(o?.value ?? '')}
                matchTriggerWidth
                buttonProps={{ className: 'w-full' }}
                caret
            />
        </FormField>
    );
}
