/**
 * An External auditor's grant has two writers (#6044, auditor step 15).
 *
 *   - `usecases/external-auditors.ts` — the pane: invite (the grant beside its
 *     invitation, one transaction), change, revoke, and the tenant's default.
 *   - `usecases/tenant-invites.ts` — redemption moves the grant from the
 *     invitation to the membership, and a re-issued invitation drops the grant
 *     its earlier, closed self carried.
 *
 * The grant IS the External auditor's authority (`resolveExternalAuditAuthority`
 * reads it on every request), so a third writer is a second way to share a
 * workspace's registers, past the pane's rules and its audit rows.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const WRITERS = ['src/app-layer/usecases/external-auditors.ts', 'src/app-layer/usecases/tenant-invites.ts'];

const DELEGATE_WRITE =
    /\.externalAuditorGrant(?:Area|Cycle|Template)?\s*\.\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"ExternalAuditorGrant(?:Area|Cycle|Template)?"/i;

const srcFiles = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({
    rel: repoRelative(abs),
    code: codeOf(readFileSync(abs, 'utf8')),
}));

describe('ExternalAuditorGrant* — single write seam', () => {
    it('the population is real', () => {
        expect(srcFiles.length).toBeGreaterThan(1000);
    });

    it('only the two writers write the grant tables, by delegate or raw SQL', () => {
        const writers = srcFiles
            .filter((f) => DELEGATE_WRITE.test(f.code) || RAW_WRITE.test(f.code))
            .map((f) => f.rel)
            .sort();
        expect(writers).toEqual(WRITERS);
    });

    it('the detector is not blind', () => {
        for (const sample of [
            'db.externalAuditorGrant.create({',
            'tx.externalAuditorGrantArea.deleteMany({',
            'db.externalAuditorGrantCycle .createMany(',
            'db.externalAuditorGrantTemplate.upsert({',
            'tx.externalAuditorGrant.update({',
        ]) {
            expect({ sample, caught: DELEGATE_WRITE.test(sample) }).toEqual({ sample, caught: true });
        }
        expect(RAW_WRITE.test('UPDATE "ExternalAuditorGrant" SET')).toBe(true);
        expect(DELEGATE_WRITE.test('db.externalAuditorGrant.findFirst({')).toBe(false);
    });
});
