'use client';

/**
 * How one document of the month is reported (Inflect Business P17):
 *
 *   Include      a code for every line, how much of the tax is deducted for a
 *                purchase, the evidence a zero rate rests on, and the
 *                protocol's own number and day where the tax is ours to charge
 *   Leave out    with a reason and what supports it; a second person confirms
 *   Not handled  a case this module does not work out, which stops the
 *                month's return until somebody decides it another way
 *
 * The codes offered are the ones the server would take for that line. Nothing
 * is decided by itself: the suggested code is only filled in, and the
 * deduction is always the person's own choice. One command id per opening.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Heading } from '@/components/ui/typography';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import {
    isTaxRef,
    TAX_EXCLUSION_REASONS,
    TAX_UNSUPPORTED_REASONS,
    taxClaimPeriods,
    taxCodesForLine,
    taxEvidenceWanted,
    taxMoney,
    type TaxCodeRuleWire,
    type TaxRulesWire,
    type TaxSourceRow,
} from '@/lib/erp/tax-ui';
import { ChoiceField, DayField } from './fields';
import { TaxFormModal } from './TaxFormModal';
import { useTaxSend } from './use-tax-send';

const DECISIONS = ['INCLUDE', 'EXCLUDE', 'UNSUPPORTED'] as const;
type Decision = (typeof DECISIONS)[number];
interface LineDraft {
    taxCode: string;
    deduction: string;
}

function onlyDeduction(rule: TaxCodeRuleWire | undefined): string {
    return rule?.deductions.length === 1 ? rule.deductions[0] : '';
}

export function ClassifyModal({
    bookId,
    periodCode,
    periods,
    rules,
    source,
    onClose,
    onDone,
}: {
    bookId: string;
    periodCode: string;
    periods: readonly string[];
    rules: TaxRulesWire;
    source: TaxSourceRow;
    onClose: () => void;
    /** The decision was recorded with this status. */
    onDone: (entryStatus: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const { saving, error, setError, send } = useTaxSend(onClose);
    const [commandId] = useState(() => newErpCommandId('erp-tax-entry'));
    const [decision, setDecision] = useState<Decision>('INCLUDE');
    const choices = useMemo(() => source.lines.map((l) => taxCodesForLine(rules.codes, source, l.vatRateBp)), [rules, source]);
    const [lines, setLines] = useState<LineDraft[]>(() =>
        source.lines.map((_, i) => {
            const rule = choices[i].find((r) => r.code === source.suggestions[i]);
            return { taxCode: rule?.code ?? '', deduction: onlyDeduction(rule) };
        }),
    );
    const [evidence, setEvidence] = useState<readonly string[]>([]);
    const [supportRef, setSupportRef] = useState('');
    const [protocolNumber, setProtocolNumber] = useState('');
    const [protocolDay, setProtocolDay] = useState('');
    const [taxPointDay, setTaxPointDay] = useState(source.taxPointDay);
    const [reason, setReason] = useState('');
    const claimPeriods = useMemo(() => taxClaimPeriods(periods, source), [periods, source]);
    const [claimedIn, setClaimedIn] = useState(source.entry?.periodCode ?? source.naturalPeriodCode);

    const chosen = lines.map((l, i) => choices[i].find((r) => r.code === l.taxCode));
    const rulesChosen = chosen.filter((r): r is TaxCodeRuleWire => r !== undefined);
    const protocol = decision === 'INCLUDE' && rulesChosen.some((r) => r.family === 'REVERSE_CHARGE');
    const wanted = decision === 'INCLUDE' ? taxEvidenceWanted(rulesChosen) : [];
    const asksPeriod = !source.voided && !protocol && claimPeriods.length > 1;

    function change(index: number, patch: Partial<LineDraft>) {
        setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));
    }

    /** What is still missing, as the sentence shown; null when it may be sent. */
    function missing(): string | null {
        if (source.voided) return null;
        if (decision === 'EXCLUDE') {
            if (!reason) return t('erp.tax.need.reason');
            return isTaxRef(supportRef) ? null : t('erp.tax.need.supportRef');
        }
        if (decision === 'UNSUPPORTED') return reason ? null : t('erp.tax.need.reason');
        if (chosen.some((r) => !r)) return t('erp.tax.need.codes');
        if (chosen.some((r, i) => r && r.deductions.length > 0 && !lines[i].deduction)) return t('erp.tax.need.deductions');
        if (protocol && !/^\d{1,10}$/.test(protocolNumber.trim())) return t('erp.tax.need.protocolNumber');
        if (protocol && !protocolDay) return t('erp.tax.need.protocolDay');
        if (supportRef.trim() && !isTaxRef(supportRef)) return t('erp.tax.need.supportRef');
        return null;
    }

    async function submit() {
        const need = missing();
        if (need) {
            setError(need);
            return;
        }
        const body: Record<string, unknown> = { bookId, commandId, sourceKind: source.sourceKind, sourceId: source.sourceId, decision: source.voided ? 'INCLUDE' : decision };
        if (asksPeriod) body.periodCode = claimedIn;
        if (!source.voided && decision === 'INCLUDE') {
            body.lines = lines.map((l, i) => ({ lineNo: i + 1, taxCode: l.taxCode, ...(l.deduction ? { deduction: l.deduction } : {}) }));
            if (wanted.length > 0) body.evidenceCodes = evidence.filter((e) => wanted.includes(e));
            if (protocol) {
                body.protocolNumber = protocolNumber.trim();
                body.protocolDay = protocolDay;
                if (taxPointDay && taxPointDay !== source.taxPointDay) body.taxPointDay = taxPointDay;
            }
        }
        if (decision === 'EXCLUDE') body.exclusionCode = reason;
        if (decision === 'UNSUPPORTED') body.unsupportedCode = reason;
        if (supportRef.trim() && (decision === 'EXCLUDE' || wanted.length > 0)) body.supportRef = supportRef.trim();
        const done = await send<{ entryStatus: string }>('/erp/tax/entries', body);
        if (done) onDone(done.entryStatus);
    }

    const money = (minor: number) => taxMoney(minor * source.sign, source.currency, locale);
    return (
        <TaxFormModal
            id="erp-tax-classify"
            title={t('erp.tax.classify.title', { number: source.documentNumber })}
            description={t('erp.tax.classify.description', {
                name: source.counterparty.legalName,
                net: money(source.netMinor),
                vat: money(source.vatMinor),
                period: periodCode,
            })}
            confirmLabel={t('erp.tax.classify.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            {source.voided ? (
                <InlineNotice variant="info">{t('erp.tax.classify.voided')}</InlineNotice>
            ) : (
                <RadioGroup
                    id="erp-tax-classify-decision"
                    aria-label={t('erp.tax.classify.decision')}
                    className="space-y-1.5"
                    value={decision}
                    onValueChange={(v) => {
                        setDecision(DECISIONS.find((d) => d === v) ?? 'INCLUDE');
                        setReason('');
                        setError(null);
                    }}
                >
                    {DECISIONS.map((d) => (
                        <label key={d} className="flex items-start gap-compact text-sm">
                            <RadioGroupItem value={d} id={`erp-tax-classify-decision-${d.toLowerCase()}`} size="sm" className="mt-0.5" />
                            <span>
                                <span className="block font-medium text-content-default">{t(`erp.tax.classify.choice.${d}`)}</span>
                                <span className="block text-content-muted">{t(`erp.tax.classify.choiceHint.${d}`)}</span>
                            </span>
                        </label>
                    ))}
                </RadioGroup>
            )}

            {!source.voided && decision === 'INCLUDE' && (
                <ol className="space-y-default" aria-label={t('erp.tax.classify.lines')}>
                    {source.lines.map((line, i) => (
                        <ShadedRow as="li" key={i} padding="none" className="space-y-compact p-default" data-testid="erp-tax-classify-line">
                            <Heading level={3}>
                                {t('erp.tax.classify.lineHeading', { line: i + 1, net: money(line.netMinor), rate: line.vatRateBp / 100 })}
                            </Heading>
                            {choices[i].length === 0 ? (
                                <p className="text-sm text-content-muted">{t('erp.tax.classify.codesNone')}</p>
                            ) : (
                                <div className="grid grid-cols-1 gap-compact md:grid-cols-2">
                                    <ChoiceField
                                        id={`erp-tax-classify-code-${i}`}
                                        label={t('erp.tax.classify.code')}
                                        options={choices[i].map((r) => ({ value: r.code, label: t(`erp.tax.code.${r.code}`) }))}
                                        value={lines[i].taxCode}
                                        onChange={(taxCode) => change(i, { taxCode, deduction: onlyDeduction(choices[i].find((r) => r.code === taxCode)) })}
                                    />
                                    {(chosen[i]?.deductions.length ?? 0) > 0 && (
                                        <ChoiceField
                                            id={`erp-tax-classify-deduction-${i}`}
                                            label={t('erp.tax.classify.deduction')}
                                            options={(chosen[i]?.deductions ?? []).map((d) => ({ value: d, label: t(`erp.tax.deduction.${d}`) }))}
                                            value={lines[i].deduction}
                                            onChange={(deduction) => change(i, { deduction })}
                                        />
                                    )}
                                </div>
                            )}
                        </ShadedRow>
                    ))}
                </ol>
            )}

            {protocol && (
                <div className="space-y-default" id="erp-tax-classify-protocol">
                    <p className="text-sm text-content-muted">{t('erp.tax.classify.protocolHint')}</p>
                    <div className="grid grid-cols-1 gap-compact md:grid-cols-3">
                        <FormField label={t('erp.tax.classify.protocolNumber')} required>
                            <Input
                                id="erp-tax-classify-protocol-number"
                                inputMode="numeric"
                                autoComplete="off"
                                value={protocolNumber}
                                onChange={(e) => setProtocolNumber(e.target.value)}
                                maxLength={10}
                            />
                        </FormField>
                        <DayField id="erp-tax-classify-tax-point" label={t('erp.tax.classify.taxPointDay')} value={taxPointDay} onChange={setTaxPointDay} />
                        <DayField
                            id="erp-tax-classify-protocol-day"
                            label={t('erp.tax.classify.protocolDay')}
                            value={protocolDay}
                            onChange={setProtocolDay}
                            before={taxPointDay || source.taxPointDay}
                        />
                    </div>
                </div>
            )}

            {wanted.length > 0 && (
                <div className="space-y-compact" id="erp-tax-classify-evidence">
                    <p className="text-sm text-content-muted">{t('erp.tax.classify.evidenceHint')}</p>
                    <div role="group" aria-label={t('erp.tax.classify.evidence')} className="flex flex-wrap gap-default">
                        {wanted.map((code) => (
                            <label key={code} className="flex items-center gap-compact text-sm">
                                <Checkbox
                                    id={`erp-tax-classify-evidence-${code}`}
                                    size="sm"
                                    checked={evidence.includes(code)}
                                    onCheckedChange={(v) => setEvidence((held) => (v === true ? [...held.filter((c) => c !== code), code] : held.filter((c) => c !== code)))}
                                />
                                {t(`erp.tax.evidence.${code}`)}
                            </label>
                        ))}
                    </div>
                </div>
            )}

            {decision !== 'INCLUDE' && (
                <ChoiceField
                    id="erp-tax-classify-reason"
                    label={t('erp.tax.classify.reason')}
                    options={
                        decision === 'EXCLUDE'
                            ? TAX_EXCLUSION_REASONS.map((r) => ({ value: r, label: t(`erp.tax.exclusion.${r}`) }))
                            : TAX_UNSUPPORTED_REASONS.map((r) => ({ value: r, label: t(`erp.tax.block.${r}`) }))
                    }
                    value={reason}
                    onChange={setReason}
                />
            )}

            {(wanted.length > 0 || decision === 'EXCLUDE') && (
                <FormField label={t('erp.tax.supportRef')} description={t('erp.tax.supportRefHint')} required={decision === 'EXCLUDE'}>
                    <Input id="erp-tax-classify-support" value={supportRef} onChange={(e) => setSupportRef(e.target.value)} maxLength={120} autoComplete="off" />
                </FormField>
            )}

            {asksPeriod && (
                <ChoiceField
                    id="erp-tax-classify-period"
                    label={t('erp.tax.classify.reportIn')}
                    description={t('erp.tax.classify.reportInHint')}
                    options={claimPeriods.map((p) => ({ value: p, label: p }))}
                    value={claimedIn}
                    onChange={setClaimedIn}
                />
            )}
        </TaxFormModal>
    );
}
