/**
 * THE DIGEST OF AN ISSUED OUTBOUND TOKEN HAS ONE WRITER AND ONE JUDGE.
 *
 * `/api/mcp/entra-grant` and `/api/mcp/entra-service-principal` admit only a
 * token Inflect issued. What says a token was issued is
 * `IntegrationConnection.outboundTokenHash`, and it says so only while no other
 * path can set it: the credential beside it is a field an administrator types
 * into, so a second writer fed from the connection form would make a typed
 * value count as an issued one, and nothing would look wrong.
 *
 *   - the column is written by the issuing usecase and nowhere else, raw SQL
 *     included;
 *   - it is named only there, by the endpoints' authentication, and by the
 *     module both compute the digest with. So the integrations route, which
 *     answers with a list of fields by name, does not answer with it.
 *
 * Over every tracked `src/` file, as CODE (comments blanked).
 */
import { readFileSync } from 'fs';
import path from 'path';

import { repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');

const SOURCES = repoRelativeFiles()
    .filter((f) => f.startsWith('src/') && /\.(ts|tsx|js|mjs)$/.test(f))
    .map((file) => ({ file, code: codeOf(readFileSync(path.join(ROOT, file), 'utf8')) }));

const NAMED = /\boutboundTokenHash\b/;
/** A write: a `create`, `update` or `data` object naming the column. */
const WRITTEN = /\b(?:create|update|data)\s*:\s*\{[^}]*\boutboundTokenHash\s*:/;

const WRITER = 'src/app-layer/usecases/mcp-server-token.ts';
const JUDGE = 'src/app-layer/usecases/entra-grant-auth.ts';
/** Exports the digest FUNCTION, which carries the column's name. */
const DIGEST = 'src/lib/integrations/outbound-endpoint.ts';

const filesWhere = (pattern: RegExp) =>
    SOURCES.filter((s) => pattern.test(s.code))
        .map((s) => s.file)
        .sort();

describe('the issued-token digest', () => {
    it('is written by the issuing usecase alone', () => {
        expect(SOURCES.length).toBeGreaterThan(1000);
        expect(filesWhere(WRITTEN)).toEqual([WRITER]);
    });

    it('is named by nothing but its writer, its judge and the digest they share', () => {
        // Every spelling: a second writer that spread the column in from an
        // object, or named it in raw SQL, would still have to name it.
        expect(filesWhere(NAMED)).toEqual([JUDGE, WRITER, DIGEST].sort());
    });

    it('the write detector sees a write and not a read', () => {
        expect(WRITTEN.test('db.x.update({ where: {}, data: { outboundTokenHash: h } })')).toBe(true);
        expect(WRITTEN.test('select: { outboundTokenHash: true }')).toBe(false);
    });
});
