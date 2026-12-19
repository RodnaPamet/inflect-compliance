/**
 * The admin members and roles pages re-say a custom-role carriage refusal in
 * the reader's language from the API error body, through
 * `customRoleCarriageRefusalOf` (`src/lib/roles.ts`). It must read back
 * exactly what the server put in `error.details` (`customRoleCarriageDetails`)
 * and must not mistake any other error, or a malformed body, for one.
 */
import {
    CUSTOM_ROLE_ADMIN_BASE_REFUSAL,
    CUSTOM_ROLE_ADMIN_KEYS_REFUSAL,
    customRoleCarriageDetails,
    customRoleCarriageRefusalOf,
    unassignableRoleMessage,
} from '@/lib/roles';

const bodyOf = (details: unknown) => ({ error: { code: 'CONFLICT', message: 'refused', details } });

describe('customRoleCarriageRefusalOf — the server details read back', () => {
    it('reads a base refusal the server wrote, with no keys', () => {
        const details = customRoleCarriageDetails({ reason: CUSTOM_ROLE_ADMIN_BASE_REFUSAL, baseRole: 'ADMIN' });
        expect(customRoleCarriageRefusalOf(bodyOf(details))).toEqual({
            reason: CUSTOM_ROLE_ADMIN_BASE_REFUSAL,
            keys: [],
            baseRole: 'ADMIN',
            blockingMemberships: 0,
        });
    });

    it('reads a keys refusal the server wrote, keys named as admin.<key>, with its blocking count', () => {
        const details = customRoleCarriageDetails(
            { reason: CUSTOM_ROLE_ADMIN_KEYS_REFUSAL, keys: ['scim', 'sso'] },
            { blockingMemberships: 3 },
        );
        expect(customRoleCarriageRefusalOf(bodyOf(details))).toEqual({
            reason: CUSTOM_ROLE_ADMIN_KEYS_REFUSAL,
            keys: ['admin.scim', 'admin.sso'],
            baseRole: null,
            blockingMemberships: 3,
        });
    });

    it('keeps only the string keys of a malformed list, and reads wrong-kind fields as absent', () => {
        expect(
            customRoleCarriageRefusalOf(
                bodyOf({
                    reason: CUSTOM_ROLE_ADMIN_KEYS_REFUSAL,
                    keys: ['admin.scim', 7, null, 'admin.sso'],
                    baseRole: 42,
                    blockingMemberships: '3',
                }),
            ),
        ).toEqual({
            reason: CUSTOM_ROLE_ADMIN_KEYS_REFUSAL,
            keys: ['admin.scim', 'admin.sso'],
            baseRole: null,
            blockingMemberships: 0,
        });
        expect(
            customRoleCarriageRefusalOf(bodyOf({ reason: CUSTOM_ROLE_ADMIN_BASE_REFUSAL, keys: 'admin.scim' })),
        ).toEqual({ reason: CUSTOM_ROLE_ADMIN_BASE_REFUSAL, keys: [], baseRole: null, blockingMemberships: 0 });
    });

    it('is null for any other refusal, and for a body that is not an error', () => {
        expect(customRoleCarriageRefusalOf(bodyOf({ reason: 'BUILT_IN_SCOPE_ROLE_CARRIES_NO_CUSTOM_ROLE' }))).toBeNull();
        expect(customRoleCarriageRefusalOf(bodyOf(undefined))).toBeNull();
        expect(customRoleCarriageRefusalOf({ error: {} })).toBeNull();
        expect(customRoleCarriageRefusalOf({})).toBeNull();
        expect(customRoleCarriageRefusalOf(null)).toBeNull();
        expect(customRoleCarriageRefusalOf(undefined)).toBeNull();
    });
});

describe('unassignableRoleMessage — a value that is no role at all', () => {
    it('says the role is invalid rather than where it is assigned', () => {
        expect(unassignableRoleMessage('SUPERUSER')).toBe('Invalid role: SUPERUSER');
        expect(unassignableRoleMessage('owner')).toBe('Invalid role: owner');
    });
});
