/**
 * THE TWO DECISIONS THE CONNECTION FORM MAKES (#4008).
 *
 * `buildConnectionBody` was extracted from `handleSave` in an 827-line client
 * component precisely so these could be asserted. A page-level attempt needed
 * eight mocks and shims — `next-intl`, `next/navigation`, a spread of
 * `tenant-context-provider`, four child cards, two fixtures rebuilt from their
 * real types, an `act()` wrapper, a `scrollIntoView` shim — and still timed out.
 * The blockers are on #4008. Here it is a pure function and the cases are plain.
 */
import {
    buildConnectionBody,
    isConnectionNameCharacterRefusal,
    isIdentityConnectionOwnerRefusal,
    isStoredCredentialHostRefusal,
} from '@/lib/integrations/config-form-values';

const base = {
    provider: 'mcp-server',
    name: 'sap stub',
    config: { url: 'https://stub.example.test/mcp' },
    secrets: {},
    editingId: null as string | null,
    configFields: [{ key: 'url', type: 'string' }],
};

describe('decision 1 — `secrets` is omitted unless something was typed', () => {
    it('omits it for an untouched form', () => {
        const body = buildConnectionBody(base);
        expect(body).not.toHaveProperty('secrets');
        // The positive half: everything else IS there, so "no secrets" is not
        // "nothing was built".
        expect(body).toMatchObject({ provider: 'mcp-server', name: 'sap stub' });
    });

    it('sends it when a value is typed', () => {
        const body = buildConnectionBody({ ...base, secrets: { authorization: 'Bearer x' } });
        expect(body.secrets).toEqual({ authorization: 'Bearer x' });
    });

    it('OMITS it when a value is typed and then cleared — the wipe path', () => {
        // The case with teeth. `{ authorization: '' }` is a key with an empty
        // value, which the server encrypts OVER the stored credential; only
        // `.trim().length > 0` stops it. An untouched form holds `{}` and is
        // safe twice over, so this sequence — start replacing a credential,
        // change your mind, clear the box — is the one that reaches the wipe.
        expect(buildConnectionBody({ ...base, secrets: { authorization: '' } }))
            .not.toHaveProperty('secrets');
        // Whitespace only, which `.trim()` is what catches.
        expect(buildConnectionBody({ ...base, secrets: { authorization: '   ' } }))
            .not.toHaveProperty('secrets');
    });

    it('sends the WHOLE bag when any one field has a value', () => {
        // `some`, not `every`: a provider with two secret fields where the
        // operator fills one must still send both, or the untouched one arrives
        // as an empty string over a stored value — the same wipe, one field
        // along. Swapping `some` for `every` fails this.
        const body = buildConnectionBody({
            ...base,
            secrets: { clientId: 'abc', clientSecret: '' },
        });
        expect(body.secrets).toEqual({ clientId: 'abc', clientSecret: '' });
    });
});

describe('decision 2 — declared booleans go out as booleans', () => {
    it('converts only keys the provider DECLARES boolean', () => {
        const body = buildConnectionBody({
            ...base,
            config: { writesEnabled: 'true', label: 'true' },
            configFields: [
                { key: 'writesEnabled', type: 'boolean' },
                { key: 'label', type: 'string' },
            ],
        });
        // The declared one becomes a real boolean; the string field keeps the
        // word. The Entra writer's `config.writesEnabled !== true` is strict, so
        // the first being `'true'` leaves the feature off with no error.
        expect(body.configJson).toEqual({ writesEnabled: true, label: 'true' });
    });

    it('converts false as well as true', () => {
        const body = buildConnectionBody({
            ...base,
            config: { writesEnabled: 'false' },
            configFields: [{ key: 'writesEnabled', type: 'boolean' }],
        });
        expect(body.configJson).toEqual({ writesEnabled: false });
    });

    it('passes through a value the checkbox could not have produced', () => {
        // `'yes'` did not come from this form, and guessing at it is what the
        // strict comparison exists to refuse.
        const body = buildConnectionBody({
            ...base,
            config: { writesEnabled: 'yes' },
            configFields: [{ key: 'writesEnabled', type: 'boolean' }],
        });
        expect(body.configJson).toEqual({ writesEnabled: 'yes' });
    });
});

describe('decision 3 — an edit carries the connection\'s current isEnabled (#4466)', () => {
    it('sends isEnabled: false when editing a DISABLED connection', () => {
        // The case with teeth. The server reads an absent `isEnabled` as true on
        // the update path, so without this an edit of a disabled connection —
        // correcting its name, say — silently turns its syncs back on.
        const body = buildConnectionBody({ ...base, editingId: 'conn-1', editingIsEnabled: false });
        expect(body.isEnabled).toBe(false);
    });

    it('sends isEnabled: true when editing an enabled connection', () => {
        const body = buildConnectionBody({ ...base, editingId: 'conn-1', editingIsEnabled: true });
        expect(body.isEnabled).toBe(true);
    });

    it('sends no isEnabled when creating, whatever it is handed', () => {
        // A create takes the server's default; the edit-time state is not a
        // create-time choice.
        expect(buildConnectionBody({ ...base, editingIsEnabled: false })).not.toHaveProperty('isEnabled');
    });
});

describe('the id', () => {
    it('is present when editing and absent when creating', () => {
        expect(buildConnectionBody({ ...base, editingId: 'conn-1' }).id).toBe('conn-1');
        expect(buildConnectionBody(base)).not.toHaveProperty('id');
        // An empty string is not an id — the original wrote `if (editingId)`,
        // and a falsy value must not produce `id: ''`, which the server would
        // read as an update of a connection that does not exist.
        expect(buildConnectionBody({ ...base, editingId: '' })).not.toHaveProperty('id');
    });
});

describe('decision 4 — an edit that did not change the name does not send it (#5317)', () => {
    it('omits the name when the edit left it as it was', () => {
        // The case with teeth. A label stored before the name rule may hold a
        // character the save now refuses; resending it would refuse every edit
        // of that connection for a name nobody touched.
        const body = buildConnectionBody({ ...base, editingId: 'conn-1', editingName: 'sap stub' });
        expect(body).not.toHaveProperty('name');
        expect(body).toMatchObject({ id: 'conn-1', provider: 'mcp-server' });
    });

    it('sends the name when the edit changed it', () => {
        const body = buildConnectionBody({ ...base, editingId: 'conn-1', editingName: 'old name' });
        expect(body.name).toBe('sap stub');
    });

    it('always sends the name on a create', () => {
        expect(buildConnectionBody({ ...base, editingName: 'sap stub' }).name).toBe('sap stub');
    });
});

describe('isConnectionNameCharacterRefusal — reading the name refusal off a 400', () => {
    it("reads the route schema's issue at path name", () => {
        expect(
            isConnectionNameCharacterRefusal({
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Invalid request payload',
                    details: [{ path: ['name'], code: 'custom', message: 'CONNECTION_NAME_INVALID_CHARACTERS' }],
                },
            }),
        ).toBe(true);
    });

    it("reads the usecase's reason", () => {
        expect(
            isConnectionNameCharacterRefusal({
                error: { code: 'BAD_REQUEST', message: 'x', details: { reason: 'CONNECTION_NAME_INVALID_CHARACTERS' } },
            }),
        ).toBe(true);
    });

    it('is false for any other refusal', () => {
        expect(isConnectionNameCharacterRefusal({ error: { code: 'BAD_REQUEST', message: 'Unknown provider' } })).toBe(false);
        expect(
            isConnectionNameCharacterRefusal({
                error: { code: 'VALIDATION_ERROR', details: [{ path: ['name'], message: 'name is required' }] },
            }),
        ).toBe(false);
        expect(
            isConnectionNameCharacterRefusal({
                error: {
                    code: 'VALIDATION_ERROR',
                    details: [{ path: ['provider'], message: 'CONNECTION_NAME_INVALID_CHARACTERS' }],
                },
            }),
        ).toBe(false);
        expect(isConnectionNameCharacterRefusal(null)).toBe(false);
    });
});

describe('isStoredCredentialHostRefusal — reading the moved-address refusal off a 400', () => {
    it("reads the usecase's reason", () => {
        expect(
            isStoredCredentialHostRefusal({
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'x',
                    details: { reason: 'STORED_CREDENTIAL_HOST_CHANGED', field: 'host' },
                },
            }),
        ).toBe(true);
    });

    it('is false for any other refusal, and for a test that ran and failed', () => {
        expect(isStoredCredentialHostRefusal({ error: { code: 'BAD_REQUEST', message: 'x' } })).toBe(false);
        expect(
            isStoredCredentialHostRefusal({ error: { code: 'BAD_REQUEST', details: [{ path: ['host'] }] } }),
        ).toBe(false);
        expect(isStoredCredentialHostRefusal({ valid: false, error: 'The host did not answer' })).toBe(false);
        expect(isStoredCredentialHostRefusal(null)).toBe(false);
    });
});

describe('isIdentityConnectionOwnerRefusal — reading the owner-only refusal off a 403', () => {
    it("reads the usecase's reason, and no other", () => {
        const refused = (reason: string) => ({
            error: { code: 'FORBIDDEN', message: 'x', details: { reason, fields: ['host'] } },
        });
        expect(isIdentityConnectionOwnerRefusal(refused('IDENTITY_CONNECTION_IS_OWNER_TIER'))).toBe(true);
        expect(isIdentityConnectionOwnerRefusal(refused('STORED_CREDENTIAL_HOST_CHANGED'))).toBe(false);
        expect(isIdentityConnectionOwnerRefusal({ error: { code: 'FORBIDDEN', message: 'x' } })).toBe(false);
        expect(isIdentityConnectionOwnerRefusal(null)).toBe(false);
    });
});
