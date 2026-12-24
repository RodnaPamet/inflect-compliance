/**
 * НАП's published SAF-T schema, and the only way to read it (Inflect Business
 * P19). Server only: it needs the SHA-256 and the unzipping of Node.
 *
 * The stored bytes are the official file and are never edited. They count only
 * while their SHA-256 is the published one; the one malformed declaration is
 * repaired in memory, after that check, by one exact replacement.
 */
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { SAFT_SCHEMA_GZIP_BASE64 } from './schema-103.generated';

export const SAFT_SCHEMA_VERSION = '1.0.3';
export const SAFT_SCHEMA_SHA256 = 'a152c5d02f359d7d1c132121d82db63492eed23cf0475b85f27069a2074d188f';

/** The lost quotation mark, restored. Recorded in `provenance.json` too. */
export const SAFT_SCHEMA_REPAIR = {
    find: 'xmlns:doc="urn:schemas-OECD:schema-extensions:documentation xml:lang=en"',
    replace: 'xmlns:doc="urn:schemas-OECD:schema-extensions:documentation" xml:lang="en"',
} as const;

export type SchemaText =
    | { readonly ok: true; readonly sha256: string; readonly text: string }
    | { readonly ok: false; readonly sha256: string; readonly reason: string };

export function publishedSchemaBytes(): Uint8Array {
    return gunzipSync(Buffer.from(SAFT_SCHEMA_GZIP_BASE64, 'base64'));
}

/** The schema's text, repaired, or why these bytes are not the published schema. */
export function openSchema(bytes: Uint8Array): SchemaText {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== SAFT_SCHEMA_SHA256) {
        return { ok: false, sha256, reason: 'The stored schema is not the one the National Revenue Agency published: its SHA-256 differs.' };
    }
    const parts = Buffer.from(bytes).toString('utf8').split(SAFT_SCHEMA_REPAIR.find);
    if (parts.length !== 2) {
        return { ok: false, sha256, reason: 'The declaration to repair is not in the schema exactly once.' };
    }
    return { ok: true, sha256, text: parts.join(SAFT_SCHEMA_REPAIR.replace) };
}
