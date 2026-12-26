/**
 * Count the statements a read sends, for a test that holds it to a fixed
 * number whatever the data's volume.
 *
 * Two statements belong to the process and not to the read, and come by the
 * clock, so they are left out: the audit stream asks for its settings five
 * seconds after an audit row is written, and a workspace's data key is read
 * again 30 seconds after it was cached. Counted, either made a read look one
 * or two statements dearer than the same read a moment before.
 */
import { observeQueries } from '@/lib/prisma';

const BY_THE_CLOCK = /"TenantSecuritySettings"\."auditStreamUrl"|"Tenant"\."(?:encryptedDek|previousEncryptedDek)"/;

export function countStatements(): { count: () => number; stop: () => void } {
    let statements = 0;
    const stop = observeQueries((q) => {
        if (!BY_THE_CLOCK.test(q.query)) statements += 1;
    });
    return { count: () => statements, stop };
}
