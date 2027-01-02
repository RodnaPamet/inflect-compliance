'use client';

/**
 * Records what somebody handed over, or changes what was recorded. The kind and
 * the person of a recorded document stay as they are: a document of somebody
 * else is withdrawn and recorded again.
 */
import { useMemo, useState } from 'react';
import { AsyncCombobox } from '@/components/ui/async-combobox';
import { FormField } from '@/components/ui/form-field';
import {
    applicationDraftOf, applicationOf, asksService, benefitPath, EMPTY_APPLICATION, EMPTY_NOTE, noteDraftOf, noteOf, serviceDraftOf, serviceOf,
    type ApplicationDraft, type NoteDraft, type ServiceDraft,
} from '@/lib/erp/benefits/benefits-ui';
import { DOCUMENT_KINDS, type DocumentKind } from '@/lib/erp/benefits/contract';
import type { BenefitDocumentDetail } from '@/lib/erp/benefits/wire';
import type { AbsenceView, HrPage } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { formatDate } from '@inflect/ui/lib/format-date';
import { useEmploymentSearch } from '../_time/use-hr-time';
import { DayField } from '../DayField';
import { HrDialog } from '../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../use-hr-ui';
import { ApplicationFields } from './ApplicationFields';
import { RadioChoice, ServiceFields, SickNoteFields } from './DocumentFields';
import { Choice } from './fields';

const NO_ABSENCE = 'none';

export function DocumentModal({ document: doc, today, onClose, onReread, onDone }: {
    document: BenefitDocumentDetail | null;
    today: string;
    onClose: () => void;
    onReread: () => void;
    onDone: (documentId: string) => void;
}) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    const search = useEmploymentSearch();
    const [kind, setKind] = useState<DocumentKind>(doc?.documentKind ?? 'SICK_NOTE');
    const [employmentId, setEmploymentId] = useState(doc?.person.employmentId ?? '');
    const [presentedOn, setPresentedOn] = useState(doc?.presentedOn ?? today);
    const [note, setNote] = useState<NoteDraft>(() => (doc ? noteDraftOf(doc.details) : EMPTY_NOTE));
    const [application, setApplication] = useState<ApplicationDraft>(() => (doc ? applicationDraftOf(doc.details) : EMPTY_APPLICATION));
    const [service, setService] = useState<ServiceDraft>(() => serviceDraftOf(doc?.service ?? null));
    const [absenceId, setAbsenceId] = useState(doc?.absence?.id ?? NO_ABSENCE);

    const sick = kind === 'SICK_NOTE';
    const daysKnown = sick && employmentId !== '' && note.leaveFrom !== '' && note.leaveTo >= note.leaveFrom;
    const absences = useTenantSWR<HrPage<AbsenceView>>(daysKnown ? benefitPath.absences(employmentId, note.leaveFrom, note.leaveTo) : null);
    const absenceOptions = useMemo(() => {
        const found = (absences.data?.items ?? []).filter((a) => a.absenceKind === 'SICKNESS').map((a) => ({ id: a.id, from: a.startsOn, to: a.endsOn }));
        const linked = doc?.absence && !found.some((a) => a.id === doc.absence?.id) ? [doc.absence] : [];
        return [
            { value: NO_ABSENCE, label: t('erp.benefits.absence.none') },
            ...[...linked, ...found].map((a) => ({ value: a.id, label: t('erp.benefits.absence.option', { from: formatDate(a.from), to: formatDate(a.to) }) })),
        ];
    }, [absences.data, doc, t]);
    const chosenAbsence = absenceOptions.some((o) => o.value === absenceId) ? absenceId : NO_ABSENCE;
    const showService = asksService(sick ? { reason: note.reason } : { form: application.form || 'OTHER' });

    const need = (key: string) => t(`erp.benefits.need.${key}`);
    const submit = (version: number | null) => {
        if (employmentId === '') return need('person');
        const details = sick ? noteOf(note) : applicationOf(application);
        if ('need' in details) return need(details.need);
        if (presentedOn === '') return need('presentedOn');
        const stated = showService ? serviceOf(service) : { value: null };
        if ('need' in stated) return need(stated.need);
        const linked = sick && chosenAbsence !== NO_ABSENCE ? chosenAbsence : null;
        const body = { presentedOn, details: details.value, ...(stated.value ? { service: stated.value } : {}) };
        if (doc) return send(benefitPath.document(doc.id), { expectedVersion: version, ...body, ...(sick ? { absenceId: linked } : {}) }, 'PATCH');
        const draft = { employmentId, ...body, ...(linked ? { absenceId: linked } : {}) };
        return send(benefitPath.documents(), { ...draft, commandId: commandFor(draft) });
    };

    return (
        <HrDialog
            id="benefit-doc"
            size="lg"
            title={t(doc ? 'erp.benefits.change.title' : 'erp.benefits.record.title')}
            description={t(doc ? 'erp.benefits.change.description' : 'erp.benefits.record.description')}
            submitLabel={t(doc ? 'erp.benefits.change.submit' : 'erp.benefits.record.submit')}
            version={doc?.version ?? null}
            blocked={doc ? !doc.can.change : false}
            send={submit}
            onDone={(body) => {
                onClose();
                onDone(doc?.id ?? (body as { id: string }).id);
            }}
            onReread={onReread}
            onClose={onClose}
        >
            {doc ? (
                <p className="text-sm text-content-default">
                    {t('erp.benefits.change.whose', { kind: t(`erp.benefits.kind.${kind}`), name: doc.person.name || t('erp.hr.common.nameUnknown'), number: doc.person.employmentNumber })}
                </p>
            ) : (
                <>
                    <RadioChoice
                        id="benefit-doc-kind"
                        label={t('erp.benefits.field.kind')}
                        options={DOCUMENT_KINDS.map((k) => ({ value: k, label: t(`erp.benefits.kind.${k}`), hint: t(`erp.benefits.kindHint.${k}`) }))}
                        value={kind}
                        onChange={(v) => setKind(v as DocumentKind)}
                    />
                    <FormField label={t('erp.benefits.field.person')} required>
                        <AsyncCombobox
                            id="benefit-doc-person"
                            value={employmentId || null}
                            onChange={(option) => setEmploymentId(option?.value ?? '')}
                            onSearch={search}
                            placeholder={t('erp.hrTime.common.choosePerson')}
                            searchPlaceholder={t('erp.hrTime.common.searchPeople')}
                            matchTriggerWidth
                        />
                    </FormField>
                </>
            )}
            <DayField id="benefit-doc-presented" label={t('erp.benefits.field.presentedOn')} required value={presentedOn} onChange={setPresentedOn} description={t('erp.benefits.hint.presentedOn')} />
            {sick ? <SickNoteFields draft={note} set={(part) => setNote((d) => ({ ...d, ...part }))} /> : <ApplicationFields draft={application} set={(part) => setApplication((d) => ({ ...d, ...part }))} />}
            {sick && (
                <Choice
                    id="benefit-doc-absence"
                    label={t('erp.benefits.field.absence')}
                    options={absenceOptions}
                    value={chosenAbsence}
                    onChange={setAbsenceId}
                    description={t(!daysKnown ? 'erp.benefits.absence.daysFirst' : absences.data && absenceOptions.length === 1 ? 'erp.benefits.absence.nothingFound' : 'erp.benefits.absence.hint')}
                />
            )}
            {showService && <ServiceFields draft={service} set={(part) => setService((d) => ({ ...d, ...part }))} />}
        </HrDialog>
    );
}
