/**
 * The pure parts of the CRM screens (Inflect Business P03.2b).
 *
 *   1. The account list's status filter offers the statuses the screens know
 *      (which `tests/unit/crm/screen-value-lists.test.ts` holds equal to the
 *      server's).
 *   2. Conversion: a VERIFIED company-number match is offered first and chosen
 *      by default; a name or contact suggestion is listed but never chosen;
 *      with no verified match the default is a new account.
 *   3. An edit sends only what changed, always with the version read; an
 *      emptied address or number is sent as null (removed), and an edit that
 *      changes nothing sends nothing.
 */
import { CRM_ACCOUNT_STATUSES } from '@/app/t/[tenantSlug]/(app)/crm/_shared/crm-ui';
import { ACCOUNT_STATUS_VALUES } from '@/app/t/[tenantSlug]/(app)/crm/accounts/filter-defs';
import { accountChanges } from '@/app/t/[tenantSlug]/(app)/crm/accounts/AccountFormModal';
import { personChanges } from '@/app/t/[tenantSlug]/(app)/crm/people/PersonFormModal';
import {
    defaultAccountChoice,
    orderedAccountMatches,
    type CrmMatch,
} from '@/app/t/[tenantSlug]/(app)/crm/leads/[leadId]/ConvertLeadModal';

describe("the account list's status filter", () => {
    it('offers every account status the screens know, in their order', () => {
        expect([...ACCOUNT_STATUS_VALUES]).toEqual([...CRM_ACCOUNT_STATUSES]);
    });
});

describe('conversion matching', () => {
    const similar: CrmMatch = { id: 'acc-similar', name: 'Sofia Bakery', basis: 'NAME_SIMILARITY', score: 0.92 };
    const sameEmail: CrmMatch = { id: 'acc-email', name: 'Bakery Holdings', basis: 'SAME_EMAIL' };
    const verified: CrmMatch = { id: 'acc-verified', name: 'Sofia Bakery Ltd', basis: 'VERIFIED_COMPANY_NUMBER' };

    it('chooses the verified company-number match by default, wherever the server put it', () => {
        expect(defaultAccountChoice([similar, sameEmail, verified])).toBe('acc-verified');
    });

    it('never chooses a suggestion: with no verified match the default is a new account', () => {
        const choice = defaultAccountChoice([similar, sameEmail]);
        expect(choice).not.toBe('acc-similar');
        expect(choice).not.toBe('acc-email');
        expect(choice).toBe(defaultAccountChoice([]));
    });

    it('lists the verified match first, then the suggestions in the order the server gave', () => {
        expect(orderedAccountMatches([similar, sameEmail, verified]).map((m) => m.id)).toEqual([
            'acc-verified',
            'acc-similar',
            'acc-email',
        ]);
    });
});

describe('an edit sends only what changed', () => {
    const person = {
        fullName: 'Мария Иванова',
        emailAddress: 'maria@example.test',
        phoneNumber: '+359 88 123 4567',
        visibility: 'TEAM' as const,
        version: 4,
    };

    it('sends nothing for a person nobody changed, whitespace aside', () => {
        expect(
            personChanges(person, { fullName: ' Мария Иванова ', email: 'maria@example.test', phone: '+359 88 123 4567', visibility: 'TEAM' }),
        ).toBeNull();
    });

    it('sends an emptied address or number as null, with the version read', () => {
        expect(personChanges(person, { fullName: 'Мария Иванова', email: '', phone: '  ', visibility: 'TEAM' })).toEqual({
            version: 4,
            email: null,
            phone: null,
        });
    });

    it('sends a new name and visibility, and nothing else', () => {
        expect(
            personChanges(person, { fullName: 'Мария Петрова', email: 'maria@example.test', phone: '+359 88 123 4567', visibility: 'PRIVATE' }),
        ).toEqual({ version: 4, fullName: 'Мария Петрова', visibility: 'PRIVATE' });
    });

    it('an account edit carries the version and only the changed fields', () => {
        const account = { id: 'acc-1', name: 'Sofia Bakery Ltd', status: 'PROSPECT' as const, visibility: 'TEAM' as const, version: 2 };
        expect(accountChanges(account, { name: 'Sofia Bakery Ltd ', status: 'PROSPECT', visibility: 'TEAM' })).toEqual({ version: 2 });
        expect(accountChanges(account, { name: 'Sofia Bakery', status: 'CUSTOMER', visibility: 'TEAM' })).toEqual({
            version: 2,
            name: 'Sofia Bakery',
            status: 'CUSTOMER',
        });
    });
});
