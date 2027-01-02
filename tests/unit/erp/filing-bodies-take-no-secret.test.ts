/**
 * No request about a filing carries a signing key, a PIN or a password
 * (Inflect Business P19): no body names one, and a body that is sent one
 * anyway is refused whole rather than read without it.
 */
import { z } from 'zod';
import * as cit from '@/app-layer/schemas/erp/cit.schemas';
import * as packets from '@/app-layer/schemas/erp/filing-packets.schemas';
import * as filings from '@/app-layer/schemas/erp/filings.schemas';
import * as saft from '@/app-layer/schemas/erp/saft.schemas';
import * as tax from '@/app-layer/schemas/erp/tax.schemas';

const SENT_ANYWAY = ['signingKey', 'privateKey', 'pin', 'password', 'portalPassword', 'certificate', 'secret', 'kepPin', 'token'];
const SECRET_NAME = /pin$|password|passphrase|secret|private|certificate|credential|token|signingkey|activationcode/i;
/** A reference into the customer's own vault, which KIND of credential it is, and the code Inflect itself gave to the second person. */
const NOT_A_SECRET = ['ErpNapAuthorityRequestBody.secretRef', 'ErpNapAuthorityRequestBody.credentialKind', 'ErpNapAuthorityActivateBody.activationCode'];

const bodies = [cit, packets, filings, saft, tax].flatMap((m) => Object.entries(m as Record<string, unknown>))
    .filter((e): e is [string, z.ZodType] => e[0].endsWith('Body') && e[1] instanceof z.ZodType);

interface JsonSchema { properties?: Record<string, JsonSchema>; items?: JsonSchema; anyOf?: JsonSchema[]; allOf?: JsonSchema[]; oneOf?: JsonSchema[]; additionalProperties?: unknown }

/** Every object in a body, however deep, with its path. */
function objectsIn(at: string, schema: JsonSchema): Array<{ at: string; schema: JsonSchema }> {
    const inside = [
        ...Object.entries(schema.properties ?? {}).flatMap(([k, v]) => objectsIn(`${at}.${k}`, v)),
        ...(schema.items ? objectsIn(`${at}[]`, schema.items) : []),
        ...[...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])].flatMap((v) => objectsIn(at, v)),
    ];
    return schema.properties ? [{ at, schema }, ...inside] : inside;
}
const all = bodies.flatMap(([name, body]) => objectsIn(name, z.toJSONSchema(body, { io: 'input', unrepresentable: 'any' }) as JsonSchema));

it('reads every body of the filing, tax and SAF-T requests', () => {
    expect(bodies.length).toBeGreaterThan(30);
    expect(all.length).toBeGreaterThanOrEqual(bodies.length);
});

it('names no key, PIN or password in any of them', () => {
    const named = all.flatMap((o) => Object.keys(o.schema.properties ?? {}).filter((k) => SECRET_NAME.test(k)).map((k) => `${o.at}.${k}`));
    expect(named.sort()).toEqual([...NOT_A_SECRET].sort());
});

it('takes the kind of a credential as one of two words, never as text', () => {
    const kind = (filings.ErpNapAuthorityRequestBody.shape.credentialKind as z.ZodType);
    expect(kind.safeParse('KEP').success && kind.safeParse('PIK').success).toBe(true);
    for (const other of ['1234567890', '', 'kep', null]) expect(kind.safeParse(other).success).toBe(false);
});

it('closes every object inside them to a member nobody declared', () => {
    expect(all.filter((o) => o.schema.additionalProperties !== false).map((o) => o.at)).toEqual([]);
});

/** A body with several shapes is asked through each of them. */
const shapes = bodies.flatMap(([name, body]) => (body instanceof z.ZodDiscriminatedUnion ? body.options.map((o) => [name, o as z.ZodType] as const) : [[name, body] as const]));

it.each(shapes)('%s refuses one sent anyway', (_name, body) => {
    const result = body.safeParse(Object.fromEntries(SENT_ANYWAY.map((k) => [k, 'x'])));
    expect(result.success).toBe(false);
    const refused = (result.error?.issues ?? []).flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : []));
    expect(refused.sort()).toEqual([...SENT_ANYWAY].sort());
});
