/**
 * The PM public intake surface's boundary (Islestone module A9b; Islestone's
 * `tests/guards/public-intake-boundary.test.ts` and its half of
 * `machine-caller-paths-self-authenticate.test.ts`, same licensor; its owner
 * decision 98).
 *
 * 1. The public modules (the two public pages and their parts, the two public
 *    routes and their gates in `src/lib/pm/intake/public/`) reach the
 *    application layer through ONE module, `usecases/pm/intake-public.ts`, and
 *    never read a session: no repository, no other usecase, no context
 *    builder, no NextAuth, no cookies. A public link must not be able to
 *    reach anything a workspace's members can.
 * 2. The `pm-public-intake-resolve` bypass reason is used in that usecase and
 *    nowhere else, so the surface's pre-workspace reads stay in one file, and
 *    that file never takes the global client.
 * 3. The edge opens a path, not a method (`PUBLIC_API_REGEXES`), so each route
 *    file exports a POST and nothing else, and its POST calls its gate before
 *    its usecase.
 *
 * The population comes from git; each check is proved against planted
 * sources, so it cannot pass by checking nothing.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf, declarationOf } from '../helpers/source-blocks';

const PUBLIC_ROOTS = ['src/app/pm-forms/', 'src/app/api/pm-intake/', 'src/lib/pm/intake/public/', 'src/components/pm/intake/public/'];
const USECASE = 'src/app-layer/usecases/pm/intake-public.ts';
const ALLOWED_APP_LAYER = new Set(['@/app-layer/usecases/pm/intake-public']);
const FORBIDDEN = [/^@\/lib\/tenant-context$/, /^@\/app-layer\/context$/, /^next-auth(\/|$)/, /^@next-auth\//, /^@\/auth$/, /^@\/lib\/prisma$/, /^@\/lib\/db-context$/, /^@\/lib\/pm\/db-context$/];
const PAGES = ['src/app/pm-forms/layout.tsx', 'src/app/pm-forms/[publicId]/page.tsx', 'src/app/pm-forms/confirm/[token]/page.tsx'];
const PARTS = ['src/components/pm/intake/public/PublicIntakeForm.tsx', 'src/components/pm/intake/public/ConfirmAddress.tsx'];
const ROUTES = [
    { file: 'src/app/api/pm-intake/forms/[publicId]/route.ts', gate: 'admitPublicIntakeRequest', usecase: 'submitPublicIntakeRequest' },
    { file: 'src/app/api/pm-intake/confirm/route.ts', gate: 'admitAddressConfirmation', usecase: 'confirmIntakeRequesterAddress' },
] as const;

interface Source {
    file: string;
    src: string;
}

function importsOf(src: string): string[] {
    return [...src.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]!);
}

function boundaryViolations(sources: readonly Source[]): string[] {
    const bad: string[] = [];
    for (const { file, src } of sources) {
        for (const spec of importsOf(src)) {
            if (spec.startsWith('@/app-layer/') && !ALLOWED_APP_LAYER.has(spec)) bad.push(`${file} imports ${spec}`);
            if (FORBIDDEN.some((re) => re.test(spec))) bad.push(`${file} imports ${spec}`);
            if (spec === 'next/headers' && /\bcookies\s*\(/.test(src)) bad.push(`${file} reads cookies`);
        }
        if (/\bgetTenantCtx\s*\(|\bgetServerSession\s*\(|\bgetToken\s*\(|\bauth\s*\(\s*\)/.test(codeOf(src))) bad.push(`${file} reads a session`);
    }
    return bad;
}

const resolveReasonSites = (sources: readonly Source[]) => sources.filter((s) => /reason:\s*['"]pm-public-intake-resolve['"]/.test(s.src)).map((s) => s.file);

/** Every HTTP method a route file exports, in any of the ways it can. */
const methodsOf = (src: string) => ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].filter((m) => new RegExp(`export\\s+(?:const|(?:async\\s+)?function)\\s+${m}\\b|export\\s*\\{[^}]*\\b${m}\\b`).test(codeOf(src)));

const read = (file: string): Source => ({ file, src: fs.readFileSync(path.join(REPO_ROOT, file), 'utf8') });
const ALL = repoRelativeFiles().filter((f) => /^src\/.*\.tsx?$/.test(f));
const PUBLIC = ALL.filter((f) => PUBLIC_ROOTS.some((r) => f.startsWith(r)));

describe('the PM public intake modules', () => {
    it('exist (the population is not empty)', () => {
        expect(PUBLIC).toEqual(expect.arrayContaining([...PAGES, ...PARTS, ...ROUTES.map((r) => r.file), 'src/lib/pm/intake/public/http.ts', 'src/lib/pm/intake/public/form-token.ts']));
    });

    it('reach the application layer only through intake-public.ts, and read no session', () => {
        expect(boundaryViolations(PUBLIC.map(read))).toEqual([]);
    });

    it('the check catches a planted repository import, session read and cookie read', () => {
        const bad = boundaryViolations([
            { file: 'a.tsx', src: "import { IntakeRepository } from '@/app-layer/repositories/pm/IntakeRepository';" },
            { file: 'b.tsx', src: "import { getTenantCtx } from '@/app-layer/context';\nawait getTenantCtx(p, r);" },
            { file: 'c.tsx', src: "import { cookies } from 'next/headers';\nconst c = await cookies();" },
            { file: 'd.tsx', src: "import { auth } from '@/auth';\nconst s = await auth();" },
            { file: 'ok.tsx', src: "import { getPublicIntakeForm } from '@/app-layer/usecases/pm/intake-public';" },
        ]);
        expect(bad).toEqual([
            'a.tsx imports @/app-layer/repositories/pm/IntakeRepository',
            'b.tsx imports @/app-layer/context',
            'b.tsx imports @/app-layer/context',
            'b.tsx reads a session',
            'c.tsx reads cookies',
            'd.tsx imports @/auth',
            'd.tsx reads a session',
        ]);
    });
});

describe('the pm-public-intake-resolve bypass reason', () => {
    it('is used in intake-public.ts and nowhere else, and that file takes no global client', () => {
        expect(resolveReasonSites(ALL.map(read))).toEqual([USECASE]);
        expect(importsOf(read(USECASE).src)).not.toContain('@/lib/prisma');
    });

    it('the check finds a planted site', () => {
        expect(resolveReasonSites([{ file: 'src/x.ts', src: "runWithoutRls({ reason: 'pm-public-intake-resolve' }, f)" }])).toEqual(['src/x.ts']);
    });
});

describe('the two public routes', () => {
    it('are every route under /api/pm-intake', () => {
        expect(ALL.filter((f) => f.startsWith('src/app/api/pm-intake/')).sort()).toEqual(ROUTES.map((r) => r.file).sort());
    });

    it.each(ROUTES)('$file exports a POST alone, and gates it before its usecase', ({ file, gate, usecase }) => {
        const { src } = read(file);
        expect(methodsOf(src)).toEqual(['POST']);
        const body = codeOf(declarationOf(src, 'POST'));
        const gateAt = body.search(new RegExp(`await\\s+${gate}\\s*\\(`));
        const usecaseAt = body.search(new RegExp(`${usecase}\\s*\\(`));
        expect(gateAt).toBeGreaterThan(-1);
        expect(usecaseAt).toBeGreaterThan(gateAt);
        // A refused post returns its 429 before the usecase.
        expect(body.slice(gateAt, usecaseAt)).toMatch(/if\s*\(\s*admitted\.limited\s*\)\s*return\s+admitted\.limited/);
    });

    it('the method check sees every way a file can export one', () => {
        expect(methodsOf('export const GET = f;\nexport async function POST() {}\nexport { h as DELETE };')).toEqual(['GET', 'POST', 'DELETE']);
    });
});
