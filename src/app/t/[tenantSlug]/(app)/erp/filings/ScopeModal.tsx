'use client';

/**
 * State whether the company owes the yearly return or the SAF-T file (Inflect
 * Business P19). The rules' answer is worked out while the facts are typed;
 * the person picks the stretch of days they state, or rests it on an
 * adviser's opinion, and names the document behind it. Somebody else approves.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ERP_PACKET_SERVICES, ERP_SCOPE_DECISIONS, type ErpPacketService } from '@/lib/erp/filing/contract';
import { isSha256, sha256Of } from '@/lib/erp/filing/filing-ui';
import { blankCitDraft, blankSaftDraft, citFactsOf, factsBody, positionKey, saftFactsOf } from '@/lib/erp/filing/scope-form';
import { proposeFilingScope } from '@/lib/erp/filing/scope-rules';
import { newErpCommandId } from '@/lib/erp/ledger-ui';
import { isTaxRef } from '@/lib/erp/tax-ui';
import { CloseFormModal } from '../close/CloseFormModal';
import { ChoiceField, DayField } from '../tax/fields';
import { CitFactsFields } from './CitFactsFields';
import { HashField } from './HashField';
import { SaftFactsFields } from './SaftFactsFields';
import { ScopeAnswer } from './ScopeAnswer';
import { useFilingSend } from './use-filing-send';
import { useFilingSpan } from './use-filing-words';

const ADVISER = 'ADVISER_OPINION';
const ID = 'erp-scope';

export function ScopeModal({
    bookId,
    service: initialService,
    year,
    today,
    onClose,
    onDone,
}: {
    bookId: string;
    service: ErpPacketService | null;
    year: string;
    today: string;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useTranslations('modules');
    const span = useFilingSpan();
    const { saving, error, setError, send } = useFilingSend(onClose);
    // Kept while the dialog is open, so the same input sent again is one decision.
    const [command, setCommand] = useState(() => ({ id: newErpCommandId('scope'), body: '' }));
    const [service, setService] = useState<ErpPacketService | ''>(initialService ?? '');
    const [saft, setSaft] = useState(() => blankSaftDraft(today));
    const [cit, setCit] = useState(() => blankCitDraft(year));
    const [picked, setPicked] = useState('');
    const [own, setOwn] = useState({ decision: '', from: '', to: '' });
    const [proofRef, setProofRef] = useState('');
    const [proofSha256, setProofSha256] = useState('');

    const facts = useMemo(() => (service === 'SAF_T' ? saftFactsOf(saft) : service === 'CIT_ANNUAL_RETURN' ? citFactsOf(cit) : null), [service, saft, cit]);
    const proposal = useMemo(() => (facts ? proposeFilingScope(facts) : null), [facts]);
    const positions = proposal?.positions ?? [];
    // A choice among answers the facts no longer give is no choice.
    const choice = picked === ADVISER || positions.some((p) => positionKey(p) === picked) ? picked : positions.length === 1 ? positionKey(positions[0]) : '';
    const chosen = positions.find((p) => positionKey(p) === choice) ?? null;
    const adviser = choice === ADVISER;
    const position = chosen ?? (adviser && own.decision && own.from ? { scopeDecision: own.decision, effectiveFrom: own.from, effectiveTo: own.to || null, basisCode: ADVISER } : null);

    async function submit() {
        if (!facts) return setError(t('erp.filings.scope.need.facts'));
        if (!position) return setError(t('erp.filings.scope.need.position'));
        if (!isTaxRef(proofRef)) return setError(t('erp.filings.scope.need.proofRef'));
        if (!isSha256(proofSha256)) return setError(t('erp.filings.scope.need.proofHash'));
        const body = { bookId, facts: factsBody(facts, saft), ...position, proofRef: proofRef.trim(), proofSha256: sha256Of(proofSha256) };
        const text = JSON.stringify(body);
        const id = command.body && command.body !== text ? newErpCommandId('scope') : command.id;
        setCommand({ id, body: text });
        if (await send('/erp/filings/scope', { ...body, commandId: id })) onDone();
    }

    return (
        <CloseFormModal
            id={ID}
            title={t('erp.filings.scope.title')}
            description={t('erp.filings.scope.description')}
            confirmLabel={t('erp.filings.scope.confirm')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void submit()}
        >
            <ChoiceField
                id={`${ID}-service`}
                label={t('erp.filings.filters.service')}
                options={ERP_PACKET_SERVICES.map((s) => ({ value: s, label: t(`erp.filings.service.${s}`) }))}
                value={service}
                onChange={(s) => {
                    setService(s as ErpPacketService);
                    setPicked('');
                }}
            />
            {service === 'SAF_T' && <SaftFactsFields id={ID} draft={saft} onChange={setSaft} />}
            {service === 'CIT_ANNUAL_RETURN' && <CitFactsFields id={ID} draft={cit} onChange={setCit} />}
            {proposal && <ScopeAnswer proposal={proposal} />}
            {proposal && (
                <ChoiceField
                    id={`${ID}-position`}
                    label={t('erp.filings.scope.position')}
                    description={t(positions.length > 1 ? 'erp.filings.scope.positionHintMany' : 'erp.filings.scope.positionHint')}
                    options={[
                        ...positions.map((p) => ({
                            value: positionKey(p),
                            label: t('erp.filings.scope.positionOption', { decision: t(`erp.filings.decision.${p.scopeDecision}`), span: span(p.effectiveFrom, p.effectiveTo) }),
                        })),
                        { value: ADVISER, label: t('erp.filings.scope.adviser') },
                    ]}
                    value={choice}
                    onChange={setPicked}
                />
            )}
            {chosen && <p className="text-sm text-content-muted">{t(`erp.filings.scopeBasis.${chosen.basisCode}`)}</p>}
            {adviser && (
                <>
                    <ChoiceField
                        id={`${ID}-decision`}
                        label={t('erp.filings.scope.adviserSays')}
                        options={ERP_SCOPE_DECISIONS.map((d) => ({ value: d, label: t(`erp.filings.decision.${d}`) }))}
                        value={own.decision}
                        onChange={(decision) => setOwn({ ...own, decision })}
                    />
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <DayField id={`${ID}-from`} label={t('erp.filings.scope.from')} value={own.from} onChange={(from) => setOwn({ ...own, from })} />
                        <DayField
                            id={`${ID}-to`}
                            label={t('erp.filings.scope.to')}
                            description={t('erp.filings.scope.toHint')}
                            value={own.to}
                            onChange={(to) => setOwn({ ...own, to })}
                            required={false}
                            before={own.from || undefined}
                        />
                    </div>
                </>
            )}
            {proposal && (
                <>
                    <FormField label={t('erp.filings.scope.proofRef')} description={t('erp.filings.scope.proofRefHint')} required>
                        <Input id={`${ID}-proof`} value={proofRef} onChange={(e) => setProofRef(e.target.value)} maxLength={120} autoComplete="off" />
                    </FormField>
                    <HashField id={`${ID}-hash`} label={t('erp.filings.scope.proofHash')} value={proofSha256} onChange={setProofSha256} required />
                </>
            )}
        </CloseFormModal>
    );
}
