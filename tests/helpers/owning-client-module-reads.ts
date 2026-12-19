/**
 * Reads through the OWNING Prisma client that name no module column.
 *
 * A row policy `module_visibility` hides a module's rows only from a
 * transaction bound by `runInTenantContext`; the owning client (`prisma` /
 * `prismaRead` from `@/lib/prisma`) is not under it, so a job reading a
 * module-tagged table through it sees every module's rows, in every
 * workspace. Each such read must say which module's rows it means: a
 * `sourceModule` term in its argument. Shared by the task engine's guard
 * (P02.3) and the automation rule guard (P11.3a).
 */
import { allCallExpressionsOf, codeOf } from './source-blocks';

const CLIENTS = ['prisma', 'prismaRead'];
const READS = ['findMany', 'findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'count', 'groupBy', 'aggregate'];

/**
 * The receivers that are the owning client in this file: the client's own
 * names, and every parameter typed `PrismaClient` or a local alias admitting
 * it (a job handed the global client by its dispatcher, as the task-due
 * reminder and the automation executor are). A tenant transaction is typed
 * otherwise (`PrismaTx`, `TenantDb`), so it is not one.
 */
function owningClientsOf(code: string): string[] {
    const aliases = [...code.matchAll(/\btype\s+([A-Za-z_$][\w$]*)\s*=\s*[^;]*\bPrismaClient\b(?!\s*\[)/g)]
        .filter((m) => !/\bPick\s*</.test(m[0]))
        .map((m) => m[1]);
    const types = ['PrismaClient', ...aliases].join('|');
    const params = [...code.matchAll(new RegExp(`\\b([A-Za-z_$][\\w$]*)\\??\\s*:\\s*(?:${types})\\b`, 'g'))].map(
        (m) => m[1],
    );
    return [...new Set([...CLIENTS, ...params])];
}

/** `<rel>: <client>.<delegate>.<read>(…)` for every read of `delegates` naming no `sourceModule`. */
export function owningClientReadsNamingNoModule(rel: string, src: string, delegates: readonly string[]): string[] {
    const code = codeOf(src);
    const found: string[] = [];
    for (const client of owningClientsOf(code)) {
        for (const delegate of delegates) {
            for (const read of READS) {
                const callee = `${client}.${delegate}.${read}`;
                if (!code.includes(`${callee}(`)) continue;
                for (const call of allCallExpressionsOf(code, callee)) {
                    if (!/\bsourceModule\b/.test(call)) found.push(`${rel}: ${callee}(…)`);
                }
            }
        }
    }
    return found;
}
