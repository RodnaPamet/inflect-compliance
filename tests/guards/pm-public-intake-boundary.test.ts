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
 * 4. The inbound email webhook (A9c, `POST /api/pm-email/resend`) is held the
 *    same way to its own usecase (`usecases/pm/intake-email.ts`) and gate
 *    (`admitResendWebhook`), and the gate to its order: the deployment's
 *    switch, the per-IP limit, the capped body, the signature, and only then a
 *    parse.
 *
 * The population comes from git; each check is proved against planted
 * sources, so it cannot pass by checking nothing.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';
import { codeOf, declarationOf, functionBodyOf } from '../helpers/source-blocks';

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

const WEBHOOK = { file: 'src/app/api/pm-email/resend/route.ts', gate: 'admitResendWebhook', usecase: 'receiveInboundEmailEvent' } as const;
const WEBHOOK_USECASE = '@/app-layer/usecases/pm/intake-email';
/** What the gate does, in the order it must do it. */
const GATE_STEPS = [/!isPmInboundEmailOpen\s*\(\s*\)/, /enforceRateLimit\s*\(/, /await\s+readCappedBody\s*\(/, /verifySvixSignature\s*\(/, /WEBHOOK_SIGNATURE_REFUSED/, /JSON\.parse\s*\(/];

/** The steps of a gate's body that are missing or come before an earlier one. */
function outOfOrder(body: string): string[] {
    const bad: string[] = [];
    let last = -1;
    for (const step of GATE_STEPS) {
        const at = body.search(step);
        if (at <= last) bad.push(step.source);
        else last = at;
    }
    return bad;
}

describe('the inbound email webhook (A9c)', () => {
    it('is the one route under /api/pm-email, exports a POST alone, and gates it before its usecase', () => {
        expect(ALL.filter((f) => f.startsWith('src/app/api/pm-email/'))).toEqual([WEBHOOK.file]);
        const { src } = read(WEBHOOK.file);
        expect(methodsOf(src)).toEqual(['POST']);
        expect(importsOf(src).filter((i) => i.startsWith('@/app-layer/'))).toEqual([WEBHOOK_USECASE]);
        const body = codeOf(declarationOf(src, 'POST'));
        const gateAt = body.search(new RegExp(`await\\s+${WEBHOOK.gate}\\s*\\(`));
        const usecaseAt = body.search(new RegExp(`${WEBHOOK.usecase}\\s*\\(`));
        expect(gateAt).toBeGreaterThan(-1);
        expect(usecaseAt).toBeGreaterThan(gateAt);
        expect(body.slice(gateAt, usecaseAt)).toMatch(/if\s*\(\s*admitted\.answer\s*\)\s*return\s+admitted\.answer/);
    });

    it('its gate asks the switch, the limit, the capped body and the signature before it parses anything', () => {
        const body = codeOf(functionBodyOf(read('src/lib/pm/intake/email/http.ts').src, 'admitResendWebhook'));
        expect(outOfOrder(body)).toEqual([]);
        expect(body).not.toMatch(/\breq\.(?:json|text|formData|arrayBuffer)\s*\(/);
    });

    it('the order check catches a parse before the signature and a missing limit', () => {
        const good = 'if (!isPmInboundEmailOpen()) return; enforceRateLimit(r); await readCappedBody(r); verifySvixSignature({}); throw WEBHOOK_SIGNATURE_REFUSED; JSON.parse(b);';
        expect(outOfOrder(good)).toEqual([]);
        expect(outOfOrder(good.replace('verifySvixSignature({});', '').replace('JSON.parse(b);', 'JSON.parse(b); verifySvixSignature({});'))).not.toEqual([]);
        expect(outOfOrder(good.replace('enforceRateLimit(r);', ''))).not.toEqual([]);
    });

    it('its library reads no session and no database, and the one application file it uses is the guarded fetch', () => {
        const files = ALL.filter((f) => f.startsWith('src/lib/pm/intake/email/'));
        expect(files.length).toBeGreaterThan(8);
        const bad = files.map(read).flatMap(({ file, src }) =>
            importsOf(src)
                .filter((i) => (i.startsWith('@/app-layer/') && i !== '@/app-layer/automation/webhook-safety') || FORBIDDEN.some((re) => re.test(i)))
                .map((i) => `${file} imports ${i}`),
        );
        expect(bad).toEqual([]);
    });
});
