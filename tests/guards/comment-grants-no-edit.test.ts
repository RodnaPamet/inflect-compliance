/**
 * COMMENTING NEVER GRANTS EDITING THE ITEM (#6037).
 *
 * The design's rule for comments: reading a thread takes the item's view key,
 * posting adds `comments.create`, and nothing a comment path does may reach a
 * WRITE permission of the control, evidence, finding or checklist item it is
 * on. The comment rules, policy, usecase, emitter and routes import no write
 * policy of those domains and call no write assertion — so a later edit that
 * "reuses" one (and so ties commenting to editing, or editing to commenting)
 * fails here.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const COMMENT_FILES = [
    'src/lib/comments/comment-rules.ts',
    'src/app-layer/policies/comment.policies.ts',
    'src/app-layer/usecases/comments.ts',
    'src/app-layer/notifications/comment.ts',
    'src/app/api/t/[tenantSlug]/comments/route.ts',
    'src/app/api/t/[tenantSlug]/comments/[id]/route.ts',
];

/** A write policy or a write assertion of the four domains, or the coarse write/admin floors. */
const WRITE_REACH =
    /\b(?:assertCanWrite|assertCanAdmin|assertCanDoAuditFieldwork|mayDoAuditFieldwork|assertCan(?:Create|Update|Edit|Delete|Upload|Link)(?!Comment\b)\w*)\b|policies\/(?:control|evidence|finding|audit-fieldwork|audit)\.policies/;

/** A write key of the four domains, read off the permission set. */
const WRITE_KEY = /\b(?:controls|evidence|findings|audits)\??\.(?:create|edit|upload|manage|freeze|share|fieldwork)\b/;

describe('the comment paths reach no write permission of the item', () => {
    it('lists files that exist', () => {
        const present = new Set(repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map(repoRelative));
        expect(COMMENT_FILES.filter((f) => !present.has(f))).toEqual([]);
    });

    it.each(COMMENT_FILES)('%s', (file) => {
        const code = codeOf(readFileSync(file, 'utf8'));
        expect(code.match(WRITE_REACH)?.[0] ?? null).toBeNull();
        expect(code.match(WRITE_KEY)?.[0] ?? null).toBeNull();
    });

    it('the patterns see a write reach', () => {
        expect(WRITE_REACH.test("import { assertCanUpdateFinding } from '../policies/finding.policies';")).toBe(true);
        expect(WRITE_REACH.test('assertCanWrite(ctx);')).toBe(true);
        expect(WRITE_KEY.test('ctx.appPermissions.evidence.edit')).toBe(true);
        expect(WRITE_KEY.test('p.evidence?.view === true')).toBe(false);
    });
});
