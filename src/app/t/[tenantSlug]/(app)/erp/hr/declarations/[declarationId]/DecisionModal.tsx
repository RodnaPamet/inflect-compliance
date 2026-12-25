'use client';

/**
 * The agency's own answer (Inflect Business P24). A partly accepted form 1 is
 * stated person by person: whoever is left as accepted is recorded as accepted,
 * so the dialog says how many that is before it is saved.
 */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { DeclarationOutcome } from '@/lib/erp/declarations/contract';
import {
    attemptStepsPath, codesIn, DECLARATION_ANSWER_SOURCES, MAX_RESULT_CODES, outcomesOf, recordAnswersProblem, type RecordAnswers,
} from '@/lib/erp/declarations/declarations-ui';
import { isSha256 } from '@/lib/erp/filing/filing-ui';
import { taxInstant } from '@/lib/erp/tax-ui';
import { HashField } from '../../../filings/HashField';
import { ChoiceField, DayTimeField } from '../../../tax/fields';
import { HrDialog } from '../../HrDialog';
import { Acknowledge } from '../../payroll/[runId]/Acknowledge';
import { useCommandId } from '../../use-hr-ui';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';
import type { AttemptDialogProps, FiledRecords } from './AttemptCard';

const SEARCH_FROM = 10;

export function DecisionModal({ attempt, records, ...dialog }: AttemptDialogProps & { records: FiledRecords }) {
    const { t, person } = useDeclarationWords();
    const send = useDeclarationSend();
    const commandIdFor = useCommandId();
    const offered = outcomesOf(attempt, records.length);
    const [outcome, setOutcome] = useState<DeclarationOutcome | ''>(offered.length === 1 ? offered[0] : '');
    const [day, setDay] = useState('');
    const [time, setTime] = useState('');
    const [source, setSource] = useState('');
    const [notice, setNotice] = useState('');
    const [codes, setCodes] = useState('');
    const [answers, setAnswers] = useState<RecordAnswers>({});
    const [find, setFind] = useState('');
    const refused = records.filter((r) => answers[r.id]?.outcome === 'REJECTED');
    const wanted = find.trim().toLocaleLowerCase();
    const listed = wanted ? records.filter((r) => `${r.name ?? ''} ${r.employmentNumber}`.toLocaleLowerCase().includes(wanted)) : records;

    const compose = (expectedVersion: number | null) => {
        const decidedAt = taxInstant(day, time);
        if (!outcome) return t('erp.filings.need.outcome');
        if (!decidedAt) return t('erp.filings.need.moment');
        if (!source) return t('erp.declarations.filing.sourceMissing');
        if (!isSha256(notice)) return t('erp.filings.need.notice');
        const named = codesIn(codes);
        if (outcome === 'REJECTED' && named.length === 0) return t('erp.declarations.filing.codesMissing');
        if (named.length > MAX_RESULT_CODES) return t('erp.filings.need.fewerCodes', { max: MAX_RESULT_CODES });
        if (outcome === 'PARTLY_ACCEPTED') {
            const problem = recordAnswersProblem(records.map((r) => r.id), answers);
            if (problem) return t(`erp.declarations.filing.partly.${problem}`);
        }
        const draft = {
            step: 'DECISION', expectedVersion, outcome, decidedAt, acquisition: source, noticeSha256: notice.trim().toLowerCase(),
            ...(outcome === 'REJECTED' ? { codes: named } : {}),
            ...(outcome === 'PARTLY_ACCEPTED'
                ? {
                      records: records.map((r) =>
                          answers[r.id]?.outcome === 'REJECTED' ? { recordId: r.id, outcome: 'REJECTED', codes: codesIn(answers[r.id].codes) } : { recordId: r.id, outcome: 'ACCEPTED' },
                      ),
                  }
                : {}),
        };
        return send(attemptStepsPath(attempt.id), { ...draft, commandId: commandIdFor(draft) });
    };

    return (
        <HrDialog
            {...dialog}
            id="erp-filing-decision"
            title={t('erp.filings.attempt.confirm.decision.title')}
            description={t('erp.filings.attempt.confirm.decision.description')}
            submitLabel={t('erp.filings.attempt.confirm.decision.confirm')}
            size="lg"
            version={attempt.version}
            send={compose}
        >
            <ChoiceField
                id="erp-filing-decision-outcome"
                label={t('erp.filings.attempt.outcome')}
                description={attempt.status === 'RECEIVED' ? undefined : t('erp.declarations.filing.onlyRefused')}
                options={offered.map((o) => ({ value: o, label: t(`erp.declarations.outcome.${o}`) }))}
                value={outcome}
                onChange={(next) => setOutcome(next as DeclarationOutcome)}
            />
            <DayTimeField id="erp-filing-decision-at" dayLabel={t('erp.filings.attempt.decidedAt')} day={day} time={time} onDay={setDay} onTime={setTime} />
            <ChoiceField
                id="erp-filing-decision-source"
                label={t('erp.taxPackage.answers.how')}
                options={DECLARATION_ANSWER_SOURCES.map((s) => ({ value: s, label: t(`erp.taxPackage.acquisition.${s}`) }))}
                value={source}
                onChange={setSource}
            />
            <HashField id="erp-filing-decision-notice" label={t('erp.filings.attempt.hash.noticeSha256')} value={notice} onChange={setNotice} required />
            {outcome === 'REJECTED' && (
                <FormField label={t('erp.filings.attempt.codes')} description={t('erp.filings.attempt.codesHint')} required>
                    <Textarea id="erp-filing-decision-codes" rows={3} value={codes} onChange={(e) => setCodes(e.target.value)} />
                </FormField>
            )}
            {outcome === 'PARTLY_ACCEPTED' && (
                <div className="space-y-compact" id="erp-filing-decision-records">
                    <p className="text-sm text-content-default">{t('erp.declarations.filing.partly.how')}</p>
                    {records.length > SEARCH_FROM && (
                        <FormField label={t('erp.declarations.filing.partly.find')}>
                            <Input id="erp-filing-decision-find" value={find} autoComplete="off" onChange={(e) => setFind(e.target.value)} />
                        </FormField>
                    )}
                    <ul className="max-h-96 space-y-compact overflow-y-auto">
                        {listed.map((r) => {
                            const isRefused = answers[r.id]?.outcome === 'REJECTED';
                            return (
                                <li key={r.id} className="space-y-tight">
                                    <Acknowledge
                                        id={`erp-filing-refused-${r.id}`}
                                        checked={isRefused}
                                        onChange={(on) => setAnswers((now) => ({ ...now, [r.id]: { outcome: on ? 'REJECTED' : 'ACCEPTED', codes: now[r.id]?.codes ?? '' } }))}
                                        label={t('erp.declarations.filing.partly.refused', { name: person(r), number: r.employmentNumber })}
                                    />
                                    {isRefused && (
                                        <FormField label={t('erp.declarations.filing.partly.codes')} required>
                                            <Input
                                                id={`erp-filing-codes-${r.id}`}
                                                value={answers[r.id]?.codes ?? ''}
                                                autoComplete="off"
                                                onChange={(e) => setAnswers((now) => ({ ...now, [r.id]: { outcome: 'REJECTED', codes: e.target.value } }))}
                                            />
                                        </FormField>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    <p className="text-sm text-content-muted" role="status" id="erp-filing-decision-count">
                        {t('erp.declarations.filing.partly.count', { accepted: records.length - refused.length, refused: refused.length })}
                    </p>
                </div>
            )}
        </HrDialog>
    );
}
