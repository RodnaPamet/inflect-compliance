import { CONNECTION_NAME_INVALID_CHARACTERS } from '@/lib/text/connection-name';

/**
 * Turning a config FORM's values back into the JSON the API expects.
 *
 * The admin integrations form holds every config value as a string, because
 * every control it renders produces one — the checkbox writes `'true'` /
 * `'false'`. JSON has no such convention, and at least one consumer compares
 * strictly: the Entra writer's `config.writesEnabled !== true` is deliberately
 * strict, on the argument that a value which merely LOOKS affirmative is not a
 * considered grant of standing power to disable accounts.
 *
 * The result was a checkbox that ticked, saved, and reloaded ticked while the
 * feature stayed off, with no error anywhere — and the writer's own diagnostic
 * told the operator to "re-save the connection", which reproduced the string.
 * This is what makes that advice true.
 *
 * Deliberately NOT a general-purpose coercion:
 *   - only keys the provider DECLARES as boolean are touched, so the conversion
 *     cannot drift from what the form rendered;
 *   - only the two spellings the checkbox itself emits are converted. Anything
 *     else — `'yes'`, `'1'`, `'TRUE'` — is passed through untouched, because it
 *     did not come from this form and guessing at it is the very thing the
 *     strict comparison exists to refuse.
 */
export function coerceDeclaredBooleans(
    values: Record<string, string>,
    declaredBooleanKeys: ReadonlySet<string>,
): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(values).map(([key, value]) =>
            declaredBooleanKeys.has(key) && (value === 'true' || value === 'false')
                ? [key, value === 'true']
                : [key, value],
        ),
    );
}

/** The shape `buildConnectionBody` needs from a provider's declared field. */
export interface DeclaredConfigField {
    readonly key: string;
    readonly type: string;
}

/**
 * The request body the admin integrations form POSTs, built from form state.
 *
 * Extracted from `handleSave` (#4008) because the two decisions it makes were
 * untestable where they lived — four lines inside an 827-line client component
 * with eighteen `useState`, a mount-time fetch and five sibling cards, so any
 * test of them was really a test of the whole page. Mounting it needed eight
 * separate mocks and shims and still timed out; the blockers are listed on
 * #4008. Here the same decisions are a pure function.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * DECISION 1 — `secrets` IS OMITTED UNLESS SOMETHING WAS TYPED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `upsertIntegrationConnection` gates on key COUNT, so `{ authorization: '' }`
 * — a key with an empty value — validates, encrypts and OVERWRITES a working
 * credential with an empty string. The server cannot tell "the operator cleared
 * this field" from "the form sent its empty default", and refusing empties would
 * remove the ability to clear one deliberately.
 *
 * So this is the only thing standing between that and the wipe, and the path
 * that reaches it is *type into a secret field, then clear it* — an untouched
 * form holds `{}`, which fails the server's count check anyway. Change `some` to
 * `every`, or drop the `.trim()`, and clearing a field you had started to fill
 * destroys the stored credential with no error.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * DECISION 2 — DECLARED BOOLEANS GO OUT AS BOOLEANS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Form state is all strings. `coerceDeclaredBooleans` above records what a
 * ticked checkbox saved as `'true'` cost: the Entra writer's
 * `config.writesEnabled !== true` is deliberately strict, so the feature stayed
 * off with no error anywhere. This is the other half of that pairing — break it
 * and a connection that was writing stops writing, silently.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * DECISION 3 — AN EDIT SENDS THE CONNECTION'S CURRENT `isEnabled`
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `upsertIntegrationConnection` reads an absent `isEnabled` as `true`, on the
 * update path too, so an edit body without it is an ENABLE. Correcting the name
 * of a connection somebody had deliberately disabled used to turn its syncs and
 * checks back on, and the page said only "Connection updated" (#4466). The edit
 * form therefore carries the state the row had when it was opened, and an edit
 * never changes it; enabling is its own action on the row.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * DECISION 4 — AN EDIT THAT DID NOT CHANGE THE NAME DOES NOT SEND IT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Saving refuses a name carrying a control character or a lone surrogate
 * (#5317), and a label stored before that rule is left alone. Resending the
 * stored name with every edit would make such a connection uneditable: fixing
 * its URL would be refused for a name nobody touched. So an edit sends the name
 * only when the operator changed it, and the server keeps the stored one when
 * it is absent.
 */
export function buildConnectionBody(input: {
    readonly provider: string;
    readonly name: string;
    readonly config: Record<string, string>;
    readonly secrets: Record<string, string>;
    readonly editingId: string | null;
    readonly configFields: readonly DeclaredConfigField[];
    /**
     * The edited connection's `isEnabled` when the form was opened — see
     * DECISION 3. Ignored when creating, where the server's default applies.
     */
    readonly editingIsEnabled?: boolean;
    /**
     * The edited connection's name when the form was opened — see DECISION 4.
     * Ignored when creating.
     */
    readonly editingName?: string;
}): Record<string, unknown> {
    const declaredBoolean = new Set(
        input.configFields.filter((f) => f.type === 'boolean').map((f) => f.key),
    );

    const body: Record<string, unknown> = {
        provider: input.provider,
        name: input.name,
        configJson: coerceDeclaredBooleans(input.config, declaredBoolean),
    };
    if (input.editingId) {
        body.id = input.editingId;
        // See DECISION 3: omitting it would re-enable a disabled connection.
        if (typeof input.editingIsEnabled === 'boolean') body.isEnabled = input.editingIsEnabled;
        // See DECISION 4: an unchanged name is the stored one, which stays.
        if (input.editingName !== undefined && input.name === input.editingName) delete body.name;
    }

    // Only send secrets if any field has a value — see DECISION 1.
    const hasSecrets = Object.values(input.secrets).some((v) => v.trim().length > 0);
    if (hasSecrets) body.secrets = input.secrets;

    return body;
}

/**
 * Whether a refused save was refused for the connection NAME's characters
 * (#5317), so the form can say so beside the name field rather than in the
 * page banner.
 *
 * Two shapes carry it, and both are read: the route's schema answers a
 * `VALIDATION_ERROR` whose issue sits at `['name']` with the message
 * `CONNECTION_NAME_INVALID_CHARACTERS`, and the usecase's own check (reached by
 * callers that skip the schema) answers a `BAD_REQUEST` with
 * `details.reason` set to the same code.
 */
export function isConnectionNameCharacterRefusal(body: unknown): boolean {
    if (!body || typeof body !== 'object') return false;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return false;
    const details = (error as { details?: unknown }).details;
    if (Array.isArray(details)) {
        return details.some(
            (issue) =>
                !!issue &&
                typeof issue === 'object' &&
                Array.isArray((issue as { path?: unknown }).path) &&
                (issue as { path: unknown[] }).path[0] === 'name' &&
                (issue as { message?: unknown }).message === CONNECTION_NAME_INVALID_CHARACTERS,
        );
    }
    return (
        !!details &&
        typeof details === 'object' &&
        (details as { reason?: unknown }).reason === CONNECTION_NAME_INVALID_CHARACTERS
    );
}

/** The refusal of a save or a Test that would send a stored credential to another host or customer account. */
export const STORED_CREDENTIAL_HOST_CHANGED = 'STORED_CREDENTIAL_HOST_CHANGED' as const;

/**
 * Whether a save or a Test was refused because the connection's address changed
 * and its stored credential was not typed again, so the form can say what to do
 * in the reader's language.
 */
export function isStoredCredentialHostRefusal(body: unknown): boolean {
    return refusalReasonOf(body) === STORED_CREDENTIAL_HOST_CHANGED;
}

/** The refusal of a change to the HR feed or the written directory that only an owner may make. */
export const IDENTITY_CONNECTION_IS_OWNER_TIER = 'IDENTITY_CONNECTION_IS_OWNER_TIER' as const;

/** Whether a save was refused because it changes which HR system or directory the lifecycle acts on. */
export function isIdentityConnectionOwnerRefusal(body: unknown): boolean {
    return refusalReasonOf(body) === IDENTITY_CONNECTION_IS_OWNER_TIER;
}

/** `error.details.reason` of a refused request, when it carries one. */
function refusalReasonOf(body: unknown): unknown {
    if (!body || typeof body !== 'object') return undefined;
    const error = (body as { error?: unknown }).error;
    if (!error || typeof error !== 'object') return undefined;
    const details = (error as { details?: unknown }).details;
    if (!details || typeof details !== 'object') return undefined;
    return (details as { reason?: unknown }).reason;
}
