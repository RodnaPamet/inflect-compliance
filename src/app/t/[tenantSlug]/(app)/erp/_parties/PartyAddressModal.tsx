'use client';

/**
 * The address of a customer or supplier in one set of books. It is part of
 * what the SAF-T file says of it, so the rest of that record (its number, and
 * whether it is related) goes back as it was read.
 */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { addressBody, type PartyRole } from '@/lib/erp/parties-ui';
import { checkSaftParty } from '@/lib/erp/saft/contract';
import { SAFT_SEND, type SaftPartyWire } from '@/lib/erp/saft/saft-ui';
import { AddressFields, addressDraftOf, addressOfDraft } from '../filings/saft/AddressFields';
import { useFieldProblem, useSaftSend } from '../filings/saft/use-saft-send';
import { ActModal } from '../_shared/ActModal';
import { useErpT } from '../_shared/use-erp-ui';

const ID = 'erp-party-address';

export function PartyAddressModal({ role, bookId, party, onClose, onStale, onDone }: {
    role: PartyRole;
    bookId: string;
    party: SaftPartyWire;
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}) {
    const t = useErpT();
    // What was read when the form opened: a later read changes neither the fields nor the revision they were filled from.
    const [held] = useState(party);
    const [address, setAddress] = useState(() => addressDraftOf(held.details?.address ?? null, held.countryCode));
    const { setProblem, errorOf } = useFieldProblem();
    const { saving, error, setError, send } = useSaftSend(onStale);
    const save = async () => {
        const written = addressOfDraft(address);
        const checked = checkSaftParty(held.countryCode, { address: written, identifier: { kind: 'FROM_RECORD', value: null }, related: false });
        setProblem(checked.ok ? null : checked.problem);
        if (!checked.ok) {
            setError(t('erp.parties.checkField'));
            return;
        }
        if (await send(SAFT_SEND.party(held.partyId), addressBody(role, bookId, held.revision, written, held.details))) onDone();
    };
    return (
        <ActModal
            id={ID}
            title={t('erp.parties.address.title')}
            description={t(`erp.parties.hint.address.${role}`)}
            confirm={t('erp.parties.saveAddress')}
            size="lg"
            act={{ saving, error }}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            {held.details === null && held.revision > 0 && <InlineNotice variant="warning">{t('erp.parties.address.again')}</InlineNotice>}
            <AddressFields id={`${ID}-part`} value={address} onChange={setAddress} errorOf={errorOf} />
        </ActModal>
    );
}
