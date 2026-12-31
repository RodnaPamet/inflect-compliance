'use client';

/**
 * A new customer or supplier in one form: who it is, its numbers and its
 * address. The record is written first and its address right after it, so the
 * form stays open on the address when only that failed, and never writes the
 * record twice: a record whose answer was lost is looked for before it is
 * asked for again. The invoice and bill forms open it from their pickers.
 */
import { useCallback, useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiGet } from '@/lib/api-client';
import {
    addressProblems, emptyPartyDraft, hasAddress, matchingVendors, newAddressBody, PARTY_REFUSALS, partiesPath, partyCreateBody, partyListPath,
    partyProblems, partyRefusalKey, recordWrittenSince, refusedField, revisionOfRefusal, wasUnanswered,
    type PartyDraft, type PartyProblems, type PartyRole, type PartyRow, type VendorAnswer,
} from '@/lib/erp/parties-ui';
import { SAFT_SEND, type SaftPartyWire } from '@/lib/erp/saft/saft-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { ActModal } from '../_shared/ActModal';
import { useDocAct, type DocRefusal } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { PartyAddressFields, PartyFields, VendorQuestion } from './PartyFields';

export interface PartyFormModalProps {
    partyKind: PartyRole;
    /** The books the address is written for. */
    bookId: string;
    /** The first day of the books' first month: what a number is valid from unless the person says otherwise. */
    bookFirstDay: string;
    onClose: () => void;
    /** The record is written, with or without an address. */
    onDone: (party: { id: string; legalName: string; countryCode: string }) => void;
}

/** How far this device's clock may be ahead of the server's. */
const CLOCK_MARGIN_MS = 5 * 60_000;

export function PartyFormModal({ partyKind: role, bookId, bookFirstDay, onClose, onDone }: PartyFormModalProps) {
    const t = useErpT();
    const apiUrl = useTenantApiUrl();
    const id = `erp-new-${role.toLowerCase()}`;
    const [openedAt] = useState(() => Date.now() - CLOCK_MARGIN_MS);
    const [draft, setDraft] = useState(() => emptyPartyDraft(bookFirstDay));
    const [problems, setProblems] = useState<PartyProblems>({});
    const [vendorIds, setVendorIds] = useState<string[]>([]);
    const [vendor, setVendor] = useState<VendorAnswer>(null);
    const [vendorMissing, setVendorMissing] = useState(false);
    /** The record, once it is written and only its address is still to be saved. */
    const [saved, setSaved] = useState<PartyRow | null>(null);
    const [revision, setRevision] = useState(0);
    /** A create went out and nobody answered: the record may be there. */
    const [lost, setLost] = useState(false);
    const [looking, setLooking] = useState(false);

    const explain = useCallback(
        (refusal: DocRefusal): string | null => {
            if (wasUnanswered(refusal)) setLost(true);
            const now = revisionOfRefusal(refusal);
            if (now !== null) setRevision(now);
            const vendors = matchingVendors(refusal);
            if (vendors) {
                setVendorIds(vendors);
                return t('erp.parties.vendor.ask');
            }
            const field = refusedField(refusal, draft);
            if (field) {
                setProblems(field);
                return t('erp.parties.checkField');
            }
            const key = partyRefusalKey(role, refusal);
            return key ? t(key) : null;
        },
        [draft, role, t],
    );
    const act = useDocAct('party', PARTY_REFUSALS, { explain });

    const change = (next: PartyDraft) => {
        // Another name asks the vendor register again.
        if (next.legalName !== draft.legalName) {
            setVendorIds([]);
            setVendor(null);
        }
        setDraft(next);
        setProblems({});
    };

    const saveAddress = async (party: PartyRow) => {
        const sent = await act.send<SaftPartyWire>(SAFT_SEND.party(party.id), newAddressBody(role, bookId, draft.address, revision), 'PUT');
        if (sent) onDone(party);
        else setSaved(party);
    };

    /** The record an earlier, unanswered request wrote; `undefined` when that could not be asked. */
    const findWritten = async (): Promise<PartyRow | null | undefined> => {
        setLooking(true);
        try {
            const page = await apiGet<{ items: PartyRow[] }>(apiUrl(partyListPath(role, { q: draft.legalName })));
            return recordWrittenSince(page.items, draft, openedAt);
        } catch {
            return undefined;
        } finally {
            setLooking(false);
        }
    };

    const submit = async () => {
        if (saved) {
            const wrong = addressProblems(draft.address, true);
            setProblems(wrong);
            if (Object.keys(wrong).length === 0) await saveAddress(saved);
            return;
        }
        const wrong = partyProblems(role, draft);
        setProblems(wrong);
        const unanswered = vendorIds.length > 0 && vendor === null;
        setVendorMissing(unanswered);
        if (Object.keys(wrong).length > 0 || unanswered) return;
        let party: PartyRow | null = null;
        if (lost) {
            const found = await findWritten();
            if (found === undefined) {
                act.setError(t('erp.parties.stillUnanswered'));
                return;
            }
            party = found;
        }
        party ??= await act.send<PartyRow>(partiesPath(role), partyCreateBody(role, draft, vendor));
        if (!party) return;
        setLost(false);
        if (hasAddress(draft.address)) await saveAddress(party);
        else onDone(party);
    };

    return (
        <ActModal
            id={id}
            title={t(saved ? 'erp.parties.create.addressTitle' : `erp.parties.create.title.${role}`)}
            description={t(saved ? 'erp.parties.create.addressDescription' : `erp.parties.create.description.${role}`)}
            confirm={t(saved ? 'erp.parties.saveAddress' : `erp.parties.create.confirm.${role}`)}
            dismiss={saved ? t('erp.parties.create.withoutAddress') : undefined}
            size="lg"
            act={{ saving: act.saving || looking, error: act.error }}
            onConfirm={() => void submit()}
            onClose={() => (saved ? onDone(saved) : onClose())}
        >
            {saved ? (
                <InlineNotice variant="warning" id={`${id}-saved`}>
                    {t(`erp.parties.create.savedWithoutAddress.${role}`, { name: saved.legalName })}
                </InlineNotice>
            ) : (
                <>
                    <PartyFields id={id} role={role} bookFirstDay={bookFirstDay} draft={draft} onChange={change} problems={problems} />
                    {vendorIds.length > 0 && (
                        <VendorQuestion
                            id={id}
                            vendorId={vendorIds[0]}
                            answer={vendor}
                            onChange={(answer) => {
                                setVendor(answer);
                                setVendorMissing(false);
                            }}
                            error={vendorMissing ? t('erp.parties.vendor.missing') : undefined}
                        />
                    )}
                </>
            )}
            <PartyAddressFields
                id={id}
                role={role}
                address={draft.address}
                onChange={(address) => change({ ...draft, address })}
                problems={problems}
                required={saved !== null}
            />
        </ActModal>
    );
}
