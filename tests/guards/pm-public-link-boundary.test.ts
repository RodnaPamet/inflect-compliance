/**
 * The boundary of the PM module's public links (Islestone module 8.4e), as
 * `pm-public-intake-boundary.test.ts` holds the public forms':
 *
 * 1. What an anonymous reader is served (the page under `/pm-share/`, its parts and the
 *    pictures' route) asks the application layer through ONE file,
 *    `usecases/pm/public-link-read.ts`, takes from the projection only its types, and
 *    reads no session, no cookie and no database.
 * 2. The bypass reason `pm-public-link-resolve` is used in that file and nowhere else,
 *    once, and that file writes nothing through it.
 * 3. That file reads for nobody in particular: no use case that answers a person is in it,
 *    but the few parts named here, because whatever those learn to show would leave.
 * 4. The edge opens a path, not a method, so the route exports a GET and nothing else.
 * 5. The page has no part that runs in the browser: nothing in it can ask the workspace
 *    for more than it was given.
 *
 * The population comes from git; each check is proved against planted sources.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const PUBLIC_ROOTS = ['src/app/pm-share/', 'src/app/api/pm-share/', 'src/components/pm/public/'];
const READER = 'src/app-layer/usecases/pm/public-link-read.ts';
const ROUTE = 'src/app/api/pm-share/[token]/pictures/[ref]/route.ts';
const EXPECTED = ['src/app/pm-share/layout.tsx', 'src/app/pm-share/[token]/page.tsx', 'src/app/pm-share/[token]/not-found.tsx', 'src/components/pm/public/PublicPage.tsx', 'src/components/pm/public/PublicRoadmap.tsx', ROUTE];
/** The only application modules a public file names, and whether as types alone. */
const ALLOWED: ReadonlyMap<string, 'values' | 'types'> = new Map([
    ['@/app-layer/usecases/pm/public-link-read', 'values'],
    ['@/app-layer/domain/pm/public-view', 'types'],
]);
/** The other use cases the reader takes something from: the bytes of a file, today and the token's hash, a roadmap row's dates, the working calendar. */
const READER_TAKES = ['./attachment', './public-link', './roadmap', './working-calendar'];
const FORBIDDEN = [/^@\/lib\/tenant-context$/, /^@\/app-layer\/context$/, /^next-auth(\/|$)/, /^@next-auth\//, /^@\/auth$/, /^@\/lib\/auth(\/|$)/, /^@\/lib\/prisma$/, /^@\/lib\/db/, /^@\/lib\/pm\/db-context$/, /^@prisma\//];

interface Source {
    file: string;
    src: string;
}
interface Import {
    spec: string;
    types: boolean;
}

const importsOf = (src: string): Import[] => [
    ...[...src.matchAll(/^(?:import|export)\s+(type\s+)?[^;'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => ({ spec: m[2]!, types: m[1] !== undefined })),
    ...[...src.matchAll(/^import\s+['"]([^'"]+)['"]/gm), ...src.matchAll(/(?:import|require)\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => ({ spec: m[1]!, types: false })),
];

function violations(sources: readonly Source[]): string[] {
    return sources.flatMap(({ file, src }) => {
        const bad: string[] = [];
        for (const { spec, types } of importsOf(src)) {
            const allowed = ALLOWED.get(spec);
            if (spec.startsWith('@/app-layer/') && !(allowed === 'values' || (allowed === 'types' && types))) bad.push(`${file} imports ${spec}`);
            if (FORBIDDEN.some((re) => re.test(spec))) bad.push(`${file} imports ${spec}`);
        }
        const code = codeOf(src);
        if (/\b(?:cookies|headers|getTenantCtx|getServerSession|getSessionOrThrow|getToken|auth)\s*\(/.test(code)) bad.push(`${file} reads a session`);
        if (/^\s*['"]use client['"]/m.test(src)) bad.push(`${file} runs in the browser`);
        return bad;
    });
}

const resolveSites = (sources: readonly Source[]) => sources.flatMap((s) => [...s.src.matchAll(/reason:\s*['"]pm-public-link-resolve['"]/g)].map(() => s.file));
const methodsOf = (src: string) => ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].filter((m) => new RegExp(`export\\s+(?:const|(?:async\\s+)?function)\\s+${m}\\b|export\\s*\\{[^}]*\\b${m}\\b`).test(codeOf(src)));

const read = (file: string): Source => ({ file, src: fs.readFileSync(path.join(REPO_ROOT, file), 'utf8') });
const ALL = repoRelativeFiles().filter((f) => /^src\/.*\.tsx?$/.test(f));
const PUBLIC = ALL.filter((f) => PUBLIC_ROOTS.some((r) => f.startsWith(r)));

describe('what a public link is served from', () => {
    it('is these files (a new one is looked at here first)', () => {
        expect([...PUBLIC].sort()).toEqual([...EXPECTED].sort());
    });

    it('asks the workspace through one reader, and reads no session, no cookie and no database', () => {
        expect(violations(PUBLIC.map(read))).toEqual([]);
    });

    it('the check catches each way round it', () => {
        expect(
            violations([
                { file: 'a.tsx', src: "import { getProject } from '@/app-layer/usecases/pm/project';" },
                { file: 'b.tsx', src: "import { publicPageView } from '@/app-layer/domain/pm/public-view';" },
                { file: 'c.tsx', src: "import prisma from '@/lib/prisma';" },
                { file: 'd.tsx', src: "import { cookies } from 'next/headers';\nconst c = await cookies();" },
                { file: 'e.tsx', src: "'use client';\nimport { useState } from 'react';" },
                { file: 'f.tsx', src: "const { listItems } = await import('@/app-layer/usecases/pm/work-item');" },
                { file: 'ok.tsx', src: "import type { PublicView } from '@/app-layer/domain/pm/public-view';\nimport { openPublicLink } from '@/app-layer/usecases/pm/public-link-read';" },
            ]),
        ).toEqual([
            'a.tsx imports @/app-layer/usecases/pm/project',
            'b.tsx imports @/app-layer/domain/pm/public-view',
            'c.tsx imports @/lib/prisma',
            'd.tsx reads a session',
            'e.tsx runs in the browser',
            'f.tsx imports @/app-layer/usecases/pm/work-item',
        ]);
    });

    it('answers a GET and nothing else', () => {
        expect(ALL.filter((f) => f.startsWith('src/app/api/pm-share/'))).toEqual([ROUTE]);
        expect(methodsOf(read(ROUTE).src)).toEqual(['GET']);
        expect(methodsOf('export const GET = f;\nexport { h as DELETE };')).toEqual(['GET', 'DELETE']);
    });
});

describe('the reader', () => {
    const { src } = read(READER);

    it('is the one place that looks before a workspace is known, once, and only reads there', () => {
        expect(resolveSites(ALL.map(read))).toEqual([READER]);
        expect(resolveSites([{ file: 'x.ts', src: "runWithoutRls({ reason: 'pm-public-link-resolve' }, f)" }])).toEqual(['x.ts']);
        const bypass = codeOf(src).match(/runWithoutRls\(\{[\s\S]*?\n {4}\);/g) ?? [];
        expect(bypass).toHaveLength(1);
        expect([...bypass[0]!.matchAll(/db\.(\w+)\.(\w+)/g)].map((m) => `${m[1]}.${m[2]}`)).toEqual(['publicLink.findUnique']);
        expect(importsOf(src).map((i) => i.spec)).not.toContain('@/lib/prisma');
    });

    it('takes nothing from a use case that answers a person', () => {
        const taken = importsOf(src).filter((i) => i.spec.startsWith('./') || i.spec.startsWith('@/app-layer/usecases/'));
        expect(taken.map((i) => i.spec).sort()).toEqual(READER_TAKES);
        // By name, so that another function of the same file is a change to this line.
        const names = [...src.matchAll(/^import \{([^}]+)\} from '(\.\/[^']+)'/gm)].map((m) => `${m[2]}: ${m[1]!.split(',').map((n) => n.trim()).join(' ')}`);
        expect(names).toEqual(['./attachment: readAttachmentFile type FileReadScope', './public-link: dateOf publicLinkToday publicTokenHash', './roadmap: boundsOfRow', './working-calendar: resolveWorkingCalendars']);
    });
});
