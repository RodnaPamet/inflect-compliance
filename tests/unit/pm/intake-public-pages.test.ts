/**
 * The PM module's public intake pages (Islestone module A9b2), without a
 * database:
 *
 *   - each is shown in its workspace's language, so it gets its own
 *     catalogue, and that catalogue carries every namespace anything on the
 *     page reads, and nothing else of the module's;
 *   - every sentence the request schemas refuse a field with has the page's
 *     own in both languages, so no English of the schema's, nor zod's, reaches
 *     the person;
 *   - a form that is not open and a closed deployment are the framework's
 *     404, and their titles say nothing;
 *   - the confirmation page asks only whether its link still works, and offers
 *     nothing for one that does not.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { PUBLIC_INTAKE_MESSAGE_PATHS } from '@/components/pm/intake/public/messages';
import { workspaceMessages } from '@/lib/i18n/workspace-text';
import { fieldRefusalKey, REQUEST_FIELD_REFUSALS } from '@/lib/pm/intake/field-refusal';
import { compilePublicIntakeRequestSchema, type IntakeFormDefinition } from '@/lib/pm/intake/form-definition';
import { publicIntakeConfirmPath, publicIntakeFormPath } from '@/lib/pm/intake/paths';

import { reachFrom } from '../../helpers/client-import-graph';
import { REPO_ROOT } from '../../helpers/repo-files';

jest.mock('@/app-layer/usecases/pm/intake-public', () => ({ getPublicIntakeForm: jest.fn(), intakeConfirmLinkOpens: jest.fn() }));
jest.mock('@/components/pm/intake/public/PublicIntakeForm', () => ({ PublicIntakeForm: () => null }));
jest.mock('@/components/pm/intake/public/ConfirmAddress', () => ({ ConfirmAddress: () => null }));

import { getPublicIntakeForm, intakeConfirmLinkOpens } from '@/app-layer/usecases/pm/intake-public';
import ConfirmAddressPage, { generateMetadata as confirmMetadata } from '@/app/pm-forms/confirm/[token]/page';
import PublicIntakeFormPage, { generateMetadata as formMetadata } from '@/app/pm-forms/[publicId]/page';

const ID = 'AbCdEfGhIjKlMnOpQrStUv';
const PARTS = ['PublicIntakeForm.tsx', 'ConfirmAddress.tsx'].map((f) => path.join(REPO_ROOT, 'src/components/pm/intake/public', f));
const NOT_FOUND = expect.objectContaining({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
const view = (locale: string) => ({ publicId: ID, name: 'Report a problem', definition: {}, locale, token: 'tok' });
const readForm = getPublicIntakeForm as jest.Mock;
const linkOpens = intakeConfirmLinkOpens as jest.Mock;

function at(messages: Record<string, unknown>, dotted: string): unknown {
    return dotted.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), messages);
}

describe("the public intake pages' own catalogue", () => {
    it('carries every namespace the pages, and everything they render, read', () => {
        const reach = reachFrom(PARTS);
        const uncovered: string[] = [];
        let read = 0;
        for (const file of reach.reached.keys()) {
            for (const m of fs.readFileSync(file, 'utf8').matchAll(/useTranslations\(\s*(?:(['"])([^'"]*)\1)?\s*\)/g)) {
                read++;
                const ns = m[2] ?? '';
                if (ns === '' || !PUBLIC_INTAKE_MESSAGE_PATHS.some((p) => ns === p || ns.startsWith(`${p}.`))) uncovered.push(`${ns || '(whole catalogue)'} — ${reach.via(file)}`);
            }
        }
        // The two pages and the form read their own at least: a walk that found nothing would check nothing.
        expect(read).toBeGreaterThanOrEqual(3);
        expect(uncovered).toEqual([]);
    });

    it.each(['en', 'bg'])('finds every path in the %s catalogue, and nothing else of the module', async (locale) => {
        const messages = await workspaceMessages(locale, PUBLIC_INTAKE_MESSAGE_PATHS);
        const full = (await import(`../../../messages/${locale}.json`)).default as Record<string, unknown>;
        for (const p of PUBLIC_INTAKE_MESSAGE_PATHS) {
            expect(at(messages, p)).toBeDefined();
            expect(at(messages, p)).toEqual(at(full, p));
        }
        expect(Object.keys(messages.modules as object)).toEqual(['pm']);
        expect(Object.keys(at(messages, 'modules.pm') as object)).toEqual(['intake']);
        expect(Object.keys(at(messages, 'modules.pm.intake') as object).sort()).toEqual(['form', 'publicConfirm', 'publicForm']);
    });
});

describe('the sentence a refused field reads as', () => {
    const field = (id: string, kind: string, over: Record<string, unknown> = {}) => ({ id, kind, label: id, required: false, ...over });
    const definition = {
        intro: '',
        confirmation: '',
        requester: { name: 'REQUIRED', email: 'REQUIRED' },
        fields: [
            field('text', 'SHORT_TEXT', { required: true }),
            field('long', 'LONG_TEXT'),
            field('one', 'SELECT', { options: ['a'] }),
            field('many', 'MULTI_SELECT', { options: ['a'], required: true }),
            field('day', 'DATE'),
            field('count', 'NUMBER', { required: true }),
            field('link', 'URL'),
            field('agree', 'CHECKBOX', { required: true }),
        ],
    } as unknown as IntakeFormDefinition;
    const refusals = (request: Record<string, unknown>, d: IntakeFormDefinition = definition) => {
        const parsed = compilePublicIntakeRequestSchema(d).safeParse(request);
        return Object.fromEntries((parsed.error?.issues ?? []).map((i) => [i.path.join('.'), fieldRefusalKey(i)]));
    };

    it('is "answer this" for what was left empty', () => {
        expect(refusals({ title: '', body: '', answers: { text: '', long: '', one: '', many: [], day: '', count: '', link: '', agree: false }, requesterName: ' ', requesterEmail: '', wantsUpdates: false })).toEqual({
            title: 'title',
            'answers.text': 'required',
            'answers.many': 'required',
            'answers.count': 'required',
            'answers.agree': 'required',
            requesterName: 'name',
            requesterEmail: 'email',
        });
    });

    it('is the reason for what does not fit', () => {
        const request = { title: 'x', answers: { text: 'y'.repeat(5000), one: 'z', many: ['z'], day: '2026-02-30', count: 'ten', link: 'ftp://x', agree: true }, requesterName: 'Ada', requesterEmail: 'ada', wantsUpdates: false };
        expect(refusals(request)).toEqual({
            'answers.text': 'answer',
            'answers.one': 'option',
            'answers.many.0': 'options',
            'answers.day': 'date',
            'answers.count': 'number',
            'answers.link': 'url',
            requesterEmail: 'emailShape',
        });
        const optional = { ...definition, fields: [field('count', 'NUMBER')], requester: { name: 'OFF', email: 'OPTIONAL' } } as unknown as IntakeFormDefinition;
        expect(refusals({ title: 'x', answers: { count: '1e300' } }, optional)).toEqual({ 'answers.count': 'numberTooLarge' });
        expect(refusals({ title: 'x', answers: {}, requesterEmail: '', wantsUpdates: true }, optional)).toEqual({ requesterEmail: 'emailForUpdates' });
        expect(fieldRefusalKey(undefined)).toBeNull();
    });

    it('covers every sentence the request schemas are written with, in both languages', async () => {
        // The schemas' own sentences, from the request half of the file (the form definition's are the builder's).
        const source = fs.readFileSync(path.join(REPO_ROOT, 'src/lib/pm/intake/form-definition.ts'), 'utf8');
        const requestHalf = source.slice(source.indexOf('function answerSchema'));
        const sentences = [...requestHalf.matchAll(/'((?:Choose|Give|The number)[^']*\.)'/g)].map((m) => m[1]!);
        expect([...new Set(sentences)].sort()).toEqual(Object.keys(REQUEST_FIELD_REFUSALS).sort());
        for (const locale of ['en', 'bg']) {
            const texts = at(await workspaceMessages(locale, PUBLIC_INTAKE_MESSAGE_PATHS), 'modules.pm.intake.form.refusal') as Record<string, string>;
            for (const [sentence, key] of Object.entries(REQUEST_FIELD_REFUSALS)) {
                expect(typeof texts[key]).toBe('string');
                if (locale === 'en') expect(texts[key]).toBe(sentence);
            }
            for (const key of ['required', 'number', 'answer']) expect(typeof texts[key]).toBe('string');
        }
    });
});

describe('the form page', () => {
    beforeEach(() => readForm.mockReset());

    it('is the one 404 for a form that is not open, and its title says nothing', async () => {
        readForm.mockResolvedValue(null);
        const params = Promise.resolve({ publicId: ID });
        await expect(PublicIntakeFormPage({ params })).rejects.toEqual(NOT_FOUND);
        expect(await formMetadata({ params })).toEqual({ robots: { index: false, follow: false }, referrer: 'no-referrer' });
    });

    it("is shown in the workspace's language, titled by the form, unindexed and with no referrer", async () => {
        readForm.mockResolvedValue(view('bg'));
        const params = Promise.resolve({ publicId: ID });
        const page = await PublicIntakeFormPage({ params });
        expect(page.props.locale).toBe('bg');
        expect(page.props.children.props.lang).toBe('bg');
        expect(at(page.props.messages, 'modules.pm.intake.publicForm.sent')).toBe('Заявката ви е изпратена.');
        expect(await formMetadata({ params })).toEqual({ title: 'Report a problem', robots: { index: false, follow: false }, referrer: 'no-referrer' });
    });

    it('opens where the link says', () => {
        expect(publicIntakeFormPath(ID)).toBe(`/pm-forms/${ID}`);
        expect(publicIntakeConfirmPath('t0k', 'bg')).toBe('/pm-forms/confirm/t0k?lang=bg');
    });
});

describe('the confirmation page', () => {
    const saved = process.env.PM_INTAKE_PUBLIC_FORMS;
    const props = (token: string, lang?: string | string[]) => ({ params: Promise.resolve({ token }), searchParams: Promise.resolve({ lang }) });
    beforeEach(() => {
        readForm.mockReset();
        linkOpens.mockReset();
    });
    afterEach(() => {
        if (saved === undefined) delete process.env.PM_INTAKE_PUBLIC_FORMS;
        else process.env.PM_INTAKE_PUBLIC_FORMS = saved;
    });

    it('is the 404 while public forms are closed', async () => {
        process.env.PM_INTAKE_PUBLIC_FORMS = '0';
        await expect(ConfirmAddressPage(props('A'.repeat(43), 'en'))).rejects.toEqual(NOT_FOUND);
        expect(await confirmMetadata(props('A'.repeat(43), 'en'))).toEqual({ robots: { index: false, follow: false }, referrer: 'no-referrer' });
        expect(linkOpens).not.toHaveBeenCalled();
    });

    it('asks whether its link still works, passes the answer on, and is in the language the link names either way', async () => {
        process.env.PM_INTAKE_PUBLIC_FORMS = '1';
        for (const opens of [true, false]) {
            linkOpens.mockResolvedValue(opens);
            for (const [lang, locale] of [['bg', 'bg'], ['en', 'en'], [undefined, 'en'], ['../x', 'en'], [['bg', 'en'], 'en']] as const) {
                const page = await ConfirmAddressPage(props('anything', lang as string | string[] | undefined));
                expect(page.props.locale).toBe(locale);
                expect(page.props.children.props.children.props).toEqual({ token: 'anything', opens });
            }
        }
        expect(linkOpens).toHaveBeenCalledWith('anything');
        expect((await confirmMetadata(props('x', 'bg'))).title).toBe('Потвърдете имейл адреса си');
        expect(readForm).not.toHaveBeenCalled();
    });
});
