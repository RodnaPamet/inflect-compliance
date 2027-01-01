/**
 * What the forms of customers and suppliers work out in the browser: which
 * number a country asks for, what one form sends, and what a refusal says.
 */
import {
    addressBody, companyNumberValid, currencyOptions, emptyPartyDraft, matchingVendors, newAddressBody, nextValidFrom, numbersAskedOf, partyCreateBody,
    partyEditOf, partyListPath, partyProblems, partyRefusalKey, partyUpdateBody, recordWrittenSince, refusedField, registrationProblem, registrationStateOn,
    registrationText, revisionOfRefusal, vatNumberOf, vatNumberValid, vatOfCompanyNumber, wasUnanswered, withPartyChange, type PartyDraft, type PartyRow,
} from '@/lib/erp/parties-ui';

const DAY = '2027-01-01';
const draftWith = (...changes: Array<Partial<PartyDraft>>) => changes.reduce(withPartyChange, emptyPartyDraft(DAY));
const refusal = (reason: string | null, details: Record<string, unknown> | null = null, status = 409) => ({ status, reason, details });
const row: PartyRow = {
    id: 'p1', legalName: 'Borovets Ltd', partyKind: 'COMPANY', countryCode: 'BG', currency: 'EUR', status: 'ACTIVE', version: 4,
    createdAt: '2027-01-05T10:00:00.000Z', paymentTermsDays: 30,
};

describe('numbers', () => {
    it('fills a Bulgarian VAT number from the company number until it is typed', () => {
        expect(draftWith({ companyNumber: '201234567' }).vatNumber).toBe('BG201234567');
        expect(vatOfCompanyNumber('2012345670011')).toBe('BG201234567');
        expect(draftWith({ companyNumber: '201234567' }, { vatNumber: 'BG999999999' }, { companyNumber: '201234568' }).vatNumber).toBe('BG999999999');
        expect(draftWith({ companyNumber: '201234567' }, { vatNumber: '' }, { companyNumber: '201234568' }).vatNumber).toBe('BG201234568');
    });

    it('asks for the numbers a country gives, and a person for none', () => {
        expect(numbersAskedOf(draftWith({}))).toEqual({ company: true, vatSwitch: true, vat: true });
        expect(numbersAskedOf(draftWith({ vatRegistered: false }))).toEqual({ company: true, vatSwitch: true, vat: false });
        expect(numbersAskedOf(draftWith({ countryCode: 'DE' }))).toEqual({ company: false, vatSwitch: false, vat: true });
        expect(numbersAskedOf(draftWith({ countryCode: 'US' }))).toEqual({ company: true, vatSwitch: false, vat: false });
        expect(numbersAskedOf(draftWith({ partyKind: 'PERSON' }))).toEqual({ company: false, vatSwitch: false, vat: false });
    });

    it('writes a VAT number with its prefix once, Greece as EL', () => {
        expect(vatNumberOf('de 811 569 869', 'DE')).toBe('DE811569869');
        expect(vatNumberOf('811569869', 'DE')).toBe('DE811569869');
        expect(vatNumberOf('GR094259216', 'GR')).toBe('EL094259216');
        expect(vatNumberValid('EL094259216', 'GR')).toBe(true);
        expect(vatNumberValid('DE12', 'DE')).toBe(false);
        expect(registrationText({ registrationKind: 'VAT', countryCode: 'GR', registrationNumber: '094259216' })).toBe('EL094259216');
    });

    it('checks a company number by its country', () => {
        expect(['201234567', '8001011234', '2012345670011'].every((n) => companyNumberValid(n, 'BG'))).toBe(true);
        expect(companyNumberValid('12345678', 'BG')).toBe(false);
        expect(companyNumberValid('12-3456789', 'US')).toBe(true);
        expect(registrationProblem('VAT', 'BG', 'BG12')).toBe('vatBg');
        expect(registrationProblem('VAT', 'DE', 'DE811569869')).toBeNull();
        expect(registrationProblem('VAT', 'CH', 'CHE123456789')).toBeNull();
        expect(registrationProblem('COMPANY', 'BG', '1')).toBe('companyNumberBg');
    });

    it('says where a number stands on a day', () => {
        expect(registrationStateOn({ validFrom: DAY, validTo: null }, '2026-12-31')).toBe('LATER');
        expect(registrationStateOn({ validFrom: DAY, validTo: '2027-01-31' }, '2027-01-31')).toBe('LIVE');
        expect(registrationStateOn({ validFrom: DAY, validTo: '2027-01-31' }, '2027-02-01')).toBe('ENDED');
    });

    it('starts the next number the day after the last one of its kind ended', () => {
        const ended = [
            { registrationKind: 'VAT' as const, validTo: '2027-02-28T00:00:00.000Z' },
            { registrationKind: 'VAT' as const, validTo: '2027-01-31' },
            { registrationKind: 'COMPANY' as const, validTo: null },
        ];
        expect(nextValidFrom(ended, 'VAT', DAY)).toBe('2027-03-01');
        expect(nextValidFrom(ended, 'COMPANY', DAY)).toBe(DAY);
    });
});

describe('the form', () => {
    it('sends a Bulgarian company with both numbers from the first day of the books', () => {
        expect(partyCreateBody('CUSTOMER', draftWith({ legalName: ' Borovets Ltd ' }, { companyNumber: '201234567' }))).toEqual({
            legalName: 'Borovets Ltd', partyKind: 'COMPANY', countryCode: 'BG',
            registrations: [
                { registrationKind: 'COMPANY', countryCode: 'BG', registrationNumber: '201234567', validFrom: DAY },
                { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG201234567', validFrom: DAY },
            ],
        });
    });

    it('sends Greece without EL, which the API would keep as part of the number', () => {
        const body = partyCreateBody('CUSTOMER', draftWith({ legalName: 'Hellas AE' }, { countryCode: 'GR' }, { vatNumber: 'EL094259216' }));
        expect(body.registrations).toEqual([{ registrationKind: 'VAT', countryCode: 'GR', registrationNumber: '094259216', validFrom: DAY }]);
    });

    it('sends a supplier with its terms and the answer about the vendor', () => {
        const draft = draftWith({ partyKind: 'PERSON', legalName: 'Ivan Petrov', paymentTerms: '14' });
        expect(partyCreateBody('SUPPLIER', draft)).toEqual({ legalName: 'Ivan Petrov', partyKind: 'PERSON', countryCode: 'BG', paymentTermsDays: 14 });
        expect(partyCreateBody('SUPPLIER', draft, { same: 'v1' })).toMatchObject({ vendorId: 'v1' });
        expect(partyCreateBody('SUPPLIER', draft, 'DIFFERENT')).toMatchObject({ notTheVendor: true });
    });

    it('drops the numbers with the country, and takes the address along only when it had the same one', () => {
        const moved = draftWith({ companyNumber: '201234567' }, { countryCode: 'DE' });
        expect([moved.companyNumber, moved.vatNumber, moved.address.country]).toEqual(['', '', 'DE']);
        const own = draftWith({ address: { street: '', city: 'Wien', postalCode: '', country: 'AT' } }, { countryCode: 'DE' });
        expect(own.address.country).toBe('AT');
    });

    it('names what is missing', () => {
        expect(partyProblems('CUSTOMER', draftWith({}))).toEqual({ legalName: 'name', vatNumber: 'vatBgMissing' });
        expect(partyProblems('CUSTOMER', draftWith({ legalName: 'A', vatRegistered: false }))).toEqual({});
        expect(partyProblems('SUPPLIER', draftWith({ legalName: 'A', vatRegistered: false, paymentTerms: '400' }))).toEqual({ paymentTerms: 'paymentTerms' });
        const street = { street: 'Vitosha 1', city: '', postalCode: '', country: 'BG' };
        expect(partyProblems('CUSTOMER', draftWith({ legalName: 'A', vatRegistered: false, address: street }))).toEqual({ city: 'city' });
    });

    it('writes the address over the revision read and keeps the rest of the record', () => {
        const address = { street: ' Vitosha 1 ', city: 'Sofia', postalCode: '', country: 'BG' };
        const body = newAddressBody('CUSTOMER', 'b1', address, 2);
        expect(body).toMatchObject({ bookId: 'b1', partyKind: 'CUSTOMER', expectedRevision: 2, details: { identifier: { kind: 'FROM_RECORD', value: null }, related: false } });
        expect(body.details.address).toMatchObject({ street: 'Vitosha 1', city: 'Sofia', postalCode: null, country: 'BG' });
        const held = { address: body.details.address, identifier: { kind: 'PERSON_BG' as const, value: '******1234' }, related: true };
        expect(addressBody('CUSTOMER', 'b1', 3, body.details.address, held).details).toMatchObject({ identifier: held.identifier, related: true });
    });

    it('recognises the record an unanswered request wrote', () => {
        const since = Date.parse('2027-01-05T09:59:00Z');
        const draft = { legalName: ' Borovets  Ltd', countryCode: 'BG' };
        expect(recordWrittenSince([row], draft, since)).toBe(row);
        expect(recordWrittenSince([row], draft, Date.parse('2027-01-05T10:01:00Z'))).toBeNull();
        expect(recordWrittenSince([row], { ...draft, countryCode: 'DE' }, since)).toBeNull();
    });

    it('changes only what was changed', () => {
        const edit = partyEditOf(row);
        expect(partyUpdateBody('SUPPLIER', row, edit)).toBeNull();
        expect(partyUpdateBody('SUPPLIER', row, { ...edit, paymentTerms: '7' })).toEqual({ expectedVersion: 4, paymentTermsDays: 7 });
        expect(partyUpdateBody('CUSTOMER', row, { ...edit, legalName: 'New ', paymentTerms: '7' })).toEqual({ expectedVersion: 4, legalName: 'New' });
        expect(currencyOptions('JPY', 'en')[0].value).toBe('JPY');
    });
});

describe('the list and its refusals', () => {
    it('asks for the list by what is chosen', () => {
        expect(partyListPath('CUSTOMER', { bookId: 'b1', q: ' ab ', status: 'ACTIVE' }, 'c')).toBe('/erp/customers?bookId=b1&q=ab&status=ACTIVE&limit=50&cursor=c');
        expect(partyListPath('SUPPLIER', {})).toBe('/erp/suppliers?limit=50');
    });

    it('says who holds a number that is taken', () => {
        expect(partyRefusalKey('CUSTOMER', refusal('ERP_TAX_REGISTRATION_TAKEN', { customerId: 'c1', supplierId: null }))).toBe('erp.parties.refusal.takenSame.CUSTOMER');
        expect(partyRefusalKey('CUSTOMER', refusal('ERP_TAX_REGISTRATION_TAKEN', { customerId: null, supplierId: 's1' }))).toBe('erp.parties.refusal.takenOther.CUSTOMER');
        expect(partyRefusalKey('CUSTOMER', refusal(null, null, 403))).toBe('erp.parties.refusal.forbidden');
        expect(partyRefusalKey('CUSTOMER', refusal('SOMETHING_ELSE'))).toBeNull();
    });

    it('points at the refused field, the VAT number where it is the only one asked for', () => {
        expect(refusedField(refusal('ERP_FIELD_INVALID', { field: 'address.city' }), draftWith({}))).toEqual({ city: 'city' });
        expect(refusedField(refusal('ERP_FIELD_INVALID', { field: 'registrationNumber' }), draftWith({ countryCode: 'DE' }))).toEqual({ vatNumber: 'vatEu' });
        expect(refusedField(refusal('ERP_FIELD_INVALID', { field: 'other' }), draftWith({}))).toBeNull();
    });

    it('reads what else a refusal carries', () => {
        expect(matchingVendors(refusal('ERP_SUPPLIER_VENDOR_MATCH', { vendorIds: ['v1', 2] }))).toEqual(['v1']);
        expect(matchingVendors(refusal('ERP_STALE_VERSION'))).toBeNull();
        expect(revisionOfRefusal(refusal('ERP_STALE_VERSION', { revision: 3 }))).toBe(3);
        expect(wasUnanswered({ status: 0 }) && wasUnanswered({ status: 502 }) && !wasUnanswered({ status: 409 })).toBe(true);
    });
});
