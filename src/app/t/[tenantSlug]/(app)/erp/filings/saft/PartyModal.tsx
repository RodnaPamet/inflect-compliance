'use client';

/**
 * One customer's or supplier's details for the file (Inflect Business P19):
 * the address, the number НАП identifies it by, and whether it is a related
 * party. The name and the country stay on its own record.
 *
 * A personal number is shown by its last digits only. Left as it is shown, it
 * keeps the number on record, so it is not checked here as if it were typed.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { checkSaftParty, SAFT_IDENTIFIER_KINDS, type SaftPartyKind, type SaftPartyListItem } from '@/lib/erp/saft/contract';
import { countryLabel, identifierKindsFor, identifierTakesValue, saftPartyPath, SAFT_SEND, type SaftPartyWire } from '@/lib/erp/saft/saft-ui';
import { AddressFields, addressDraftOf, addressLine, addressOfDraft } from './AddressFields';
import { ChoiceField, Fact, FieldGroup, TextField } from './fields';
import { SaftFormModal } from './SaftFormModal';
import { useFieldProblem, useSaftSend } from './use-saft-send';

const ID = 'erp-saft-party-form';

interface Shared {
    bookId: string;
    kind: SaftPartyKind;
    /** The newest revision a refusal named: a record that no longer reads is answered as if it had none. */
    learnedRevision: number;
    onClose: () => void;
    onDone: (message: string) => void;
    onStale: (revision: number | null) => void;
}

export function PartyModal({ party, ...shared }: Shared & { party: SaftPartyListItem }) {
    const t = useTranslations('modules.erp.saft');
    // The form starts from what is on record now, so it waits for a fresh read.
    const read = useTenantSWR<SaftPartyWire>(saftPartyPath(shared.bookId, shared.kind, party.partyId), { revalidateOnFocus: false });
    const wire = read.isValidating ? null : (read.data ?? null);
    const [held, setHeld] = useState<SaftPartyWire | null>(null);
    if (wire && !held) setHeld(wire);
    if (!held) {
        return (
            <SaftFormModal id={ID} title={party.legalName} description={t('party.formDesc')} confirmLabel={t('party.save')} readOnly saving={false} error={null} onClose={shared.onClose} onConfirm={shared.onClose}>
                {read.error ? <InlineNotice variant="error">{t('loadFailed')}</InlineNotice> : <Skeleton className="h-40 w-full" />}
            </SaftFormModal>
        );
    }
    return held.can.edit ? <PartyForm {...shared} party={held} /> : <PartyFacts party={held} onClose={shared.onClose} />;
}

function PartyFacts({ party, onClose }: { party: SaftPartyWire; onClose: () => void }) {
    const t = useTranslations('modules.erp.saft');
    const locale = useLocale();
    const d = party.details;
    return (
        <SaftFormModal id={ID} title={party.legalName} description={t('party.readDesc')} confirmLabel={t('close')} readOnly saving={false} error={null} onClose={onClose} onConfirm={onClose}>
            {d ? (
                <dl className="grid grid-cols-1 gap-default sm:grid-cols-2">
                    <Fact label={t('address.title')} value={addressLine(d.address, countryLabel(d.address.country, locale))} />
                    <Fact label={t('field.identifierKind')} value={[t(`identifier.${d.identifier.kind}`), d.identifier.value].filter(Boolean).join(': ')} />
                    <Fact label={t('party.relatedShort')} value={t(d.related ? 'yes' : 'no')} />
                </dl>
            ) : (
                <p className="text-sm text-content-muted">{t('party.nothingEntered')}</p>
            )}
        </SaftFormModal>
    );
}

function PartyForm({ bookId, kind: partyKind, party, learnedRevision, onClose, onDone, onStale }: Shared & { party: SaftPartyWire }) {
    const t = useTranslations('modules.erp.saft');
    const stored = party.details;
    const [address, setAddress] = useState(() => addressDraftOf(stored?.address ?? null, party.countryCode));
    const [kind, setKind] = useState(stored?.identifier.kind ?? 'FROM_RECORD');
    const [value, setValue] = useState(stored?.identifier.value ?? '');
    const [related, setRelated] = useState(stored?.related ?? false);
    const { setProblem, errorOf } = useFieldProblem();
    const { saving, error, setError, send } = useSaftSend((details) => onStale(typeof details?.revision === 'number' ? details.revision : null));
    const kept = kind === 'PERSON_BG' && stored?.identifier.kind === 'PERSON_BG' && value === stored.identifier.value;
    // A kind on record that no longer fits the country stays in the list, so the form says what is there.
    const fitting = identifierKindsFor(party.countryCode);
    const kinds = fitting.includes(kind) ? fitting : [kind, ...fitting];

    const save = async () => {
        const identifier = { kind, value: identifierTakesValue(kind) ? value : null };
        const checked = checkSaftParty(party.countryCode, { address: addressOfDraft(address), identifier: kept ? { kind: 'FROM_RECORD', value: null } : identifier, related });
        setProblem(checked.ok ? null : checked.problem);
        if (!checked.ok) {
            setError(t('checkFields'));
            return;
        }
        const saved = await send(SAFT_SEND.party(party.partyId), {
            bookId,
            partyKind,
            expectedRevision: Math.max(party.revision, learnedRevision),
            details: kept ? { ...checked.value, identifier } : checked.value,
        });
        if (saved) onDone(t('party.saved', { name: party.legalName }));
    };
    return (
        <SaftFormModal
            id={ID}
            title={party.legalName}
            description={t('party.formDesc')}
            confirmLabel={t('party.save')}
            saving={saving}
            error={error}
            onClose={onClose}
            onConfirm={() => void save()}
        >
            <AddressFields id={`${ID}-address`} value={address} onChange={setAddress} errorOf={errorOf} />
            <FieldGroup id={`${ID}-number`} title={t('party.number')}>
                <ChoiceField
                    id={`${ID}-identifier`}
                    label={t('field.identifierKind')}
                    options={kinds.map((k) => ({ value: k, label: t(`identifier.${k}`) }))}
                    value={kind}
                    error={errorOf('identifier.kind')}
                    onChange={(next) => {
                        setKind(SAFT_IDENTIFIER_KINDS.find((k) => k === next) ?? kind);
                        setValue(next === stored?.identifier.kind ? (stored.identifier.value ?? '') : '');
                    }}
                />
                <p className="text-sm text-content-muted">{t(`identifierHint.${kind}`)}</p>
                {identifierTakesValue(kind) && (
                    <TextField
                        id={`${ID}-value`}
                        label={t('field.identifierValue')}
                        description={kept ? t('party.masked') : undefined}
                        value={value}
                        max={33}
                        error={errorOf('identifier.value')}
                        onChange={setValue}
                    />
                )}
            </FieldGroup>
            <label className="flex items-start gap-compact text-sm text-content-emphasis" htmlFor={`${ID}-related`}>
                <Checkbox id={`${ID}-related`} checked={related} onCheckedChange={(v) => setRelated(v === true)} />
                <span>
                    {t('party.related')}
                    <span className="block text-content-muted">{t('party.relatedHint')}</span>
                </span>
            </label>
        </SaftFormModal>
    );
}
