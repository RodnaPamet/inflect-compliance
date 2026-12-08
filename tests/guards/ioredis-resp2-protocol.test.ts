/**
 * Every ioredis client speaks RESP2, as ioredis 5 did.
 *
 * ioredis 6 changed the default wire protocol to RESP3 (it sends HELLO 3 on
 * connect). BullMQ runs its Lua scripts and blocking commands over the clients
 * we hand it, and its duplicates copy their options, so a client left on the
 * default would change the replies every queue, worker and the scheduler see.
 * `protocol: 2` keeps the wire exactly as it was before the upgrade.
 *
 * This walks the AST of every tracked `.ts` file under `src/` and `scripts/`
 * and fails, naming the file and line, on any `new Redis(…)` or
 * `new IORedis(…)` whose options object does not set `protocol: 2`. It also
 * fails if it finds no client at all, so it cannot pass by reading nothing.
 */
import * as fs from 'node:fs';
import * as ts from 'typescript';

import { repoFiles, repoRelative } from '../helpers/repo-files';

const CONSTRUCTOR_NAMES = new Set(['Redis', 'IORedis']);

interface Site {
    file: string;
    line: number;
    pinned: boolean;
}

function protocolOf(options: ts.ObjectLiteralExpression): string | null {
    for (const p of options.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'protocol') {
            return p.initializer.getText();
        }
    }
    return null;
}

function sitesIn(file: string): Site[] {
    const text = fs.readFileSync(file, 'utf8');
    if (!/new\s+(?:IO)?Redis\s*\(/.test(text)) return [];
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const sites: Site[] = [];
    const visit = (node: ts.Node) => {
        if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && CONSTRUCTOR_NAMES.has(node.expression.text)) {
            let options: ts.ObjectLiteralExpression | undefined;
            for (const arg of node.arguments ?? []) {
                if (ts.isObjectLiteralExpression(arg)) options = arg;
            }
            sites.push({
                file: repoRelative(file),
                line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1,
                pinned: options !== undefined && protocolOf(options) === '2',
            });
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return sites;
}

describe('every ioredis client pins RESP2', () => {
    const sites = [
        ...repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }),
        ...repoFiles({ under: 'scripts', extensions: ['.ts'] }),
    ].flatMap(sitesIn);

    it('finds the clients it is about', () => {
        // src/lib/redis.ts (two), scripts/worker.ts, scripts/scheduler.ts,
        // scripts/worker-healthcheck.ts at the time of writing.
        expect(sites.length).toBeGreaterThanOrEqual(5);
    });

    it('sets protocol: 2 on each of them', () => {
        const unpinned = sites.filter((s) => !s.pinned).map((s) => `${s.file}:${s.line}`);
        expect(unpinned).toEqual([]);
    });
});
