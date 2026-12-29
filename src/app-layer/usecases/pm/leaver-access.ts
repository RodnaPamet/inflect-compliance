/**
 * A person's public links and the import sources they connected end with their
 * membership (Platform's `usecases/leaver-access.ts`, owner decision
 * 2026-12-29), on every path that ends one: until then only a removal did.
 *
 * Both through the module's own endings: `endPublicLinks`, which every ending
 * goes through, and the removal of a source, which destroys its credential
 * (decision 722).
 */
import type { LeaverAccessHook } from '@/app-layer/usecases/leaver-access-types';
import { ImportSourceRepository } from '@/app-layer/repositories/pm/ImportRepository';
import { PublicLinkRepository } from '@/app-layer/repositories/pm/PublicLinkRepository';

import { removeImportSourcesOfLeaverInTx } from './import-source';
import { withPmRowsVisible } from './pm-rows-visible';
import { endPublicLinks } from './public-link-end';

export const pmLeaverAccessHook: LeaverAccessHook = {
    kinds: ['PUBLIC_LINK', 'IMPORT_SOURCE'],
    read: (db, scope, now) =>
        withPmRowsVisible(db, async () => [
            // No names: a project's or a page's may not be the reader's to see.
            ...(await PublicLinkRepository.madeBy(db, scope, now)).map((r) => ({
                kind: 'PUBLIC_LINK' as const, id: r.id, tenantId: r.tenantId, userId: r.createdByUserId, name: null, createdAt: r.createdAt, lastUsedAt: r.lastOpenedOn,
            })),
            ...(await ImportSourceRepository.connectedBy(db, scope)).flatMap((r) =>
                r.connectedByUserId
                    ? [{ kind: 'IMPORT_SOURCE' as const, id: r.id, tenantId: r.tenantId, userId: r.connectedByUserId, name: null, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt }]
                    : [],
            ),
        ]),
    stop: (db, ctx, rows) =>
        withPmRowsVisible(db, async () => {
            const stopped: string[] = [];
            for (const userId of new Set(rows.map((r) => r.userId))) {
                const links = rows.filter((r) => r.userId === userId && r.kind === 'PUBLIC_LINK');
                if (links.length > 0 && (await endPublicLinks(db, ctx, { madeBy: userId }, 'MAKER_LEFT')) > 0) stopped.push(...links.map((r) => r.id));
                if (rows.some((r) => r.userId === userId && r.kind === 'IMPORT_SOURCE')) stopped.push(...(await removeImportSourcesOfLeaverInTx(db, ctx, userId)));
            }
            return stopped;
        }),
};
