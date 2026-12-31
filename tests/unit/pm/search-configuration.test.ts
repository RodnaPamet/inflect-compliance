/**
 * The `pm.pm_bg_en` configuration's pure half (Islestone module A11a;
 * Islestone's `tests/unit/search/search-configuration.test.ts`, sub-phase
 * 2.7f, same licensor): the fixtures the startup and readiness checks run are
 * the ones the migration asserts, the text a vector is built from drops
 * mention tokens and is capped, the judge refuses a missing or wrong stem, and
 * the snippet is a bounded window around the match. The checks themselves:
 * `tests/unit/pm/search-startup-check.test.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';

import { judgeFixtureReadings } from '@/lib/modules/pm/contract/search-configuration';
import { MAX_VECTORISED_LENGTH, SEARCH_CONFIGURATION, SEARCH_CONFIGURATION_FIXTURES, fileNameSearchText, searchableText } from '@/lib/pm/search/configuration';
import { computeContentScore, computeRankScore } from '@/lib/pm/search/rank';
import { buildSnippet } from '@/lib/pm/search/snippet';
import { SNIPPET_LENGTH } from '@/lib/pm/search/types';

const MIGRATION = path.join(__dirname, '../../../prisma/migrations/20270116100000_pm_search_configuration/migration.sql');

describe('the configuration and its fixtures', () => {
    it('is pm.pm_bg_en, named with its schema', () => {
        expect(SEARCH_CONFIGURATION).toBe('pm.pm_bg_en');
    });

    it('the migration asserts exactly the fixtures the startup and readiness checks run', () => {
        const sql = fs.readFileSync(MIGRATION, 'utf8');
        const block = sql.slice(sql.indexOf('FOR f IN SELECT * FROM (VALUES'), sql.indexOf(') AS t(input, lexeme)'));
        const pairs = [...block.matchAll(/\('([^']+)', '([^']+)'\)/g)].map((m) => [m[1], m[2]]);
        expect(pairs).toEqual(SEARCH_CONFIGURATION_FIXTURES.map(([a, b]) => [a, b]));
    });

    it('the fixtures prove each arm: Bulgarian inflections, English words and an unknown Cyrillic word', () => {
        const inputs = SEARCH_CONFIGURATION_FIXTURES.map(([input]) => input);
        expect(inputs).toEqual(expect.arrayContaining(['задачата', 'срокът', 'running', 'щъркелоподобни']));
        expect(SEARCH_CONFIGURATION_FIXTURES.some(([input, lexeme]) => /\p{Script=Cyrillic}/u.test(input) && input !== lexeme)).toBe(true);
    });
});

describe('judgeFixtureReadings', () => {
    const all = SEARCH_CONFIGURATION_FIXTURES.map(([input, got]) => ({ input, got }));

    it('passes only when every fixture stems as pinned', () => {
        expect(judgeFixtureReadings(all)).toEqual({ ok: true });
    });

    it('refuses a wrong stem, naming it', () => {
        const r = judgeFixtureReadings(all.map((f) => (f.input === 'срокът' ? { ...f, got: 'срокът' } : f)));
        expect(r).toMatchObject({ ok: false, reason: 'fixture_mismatch' });
        expect(r.ok ? '' : r.detail).toContain('срокът');
    });

    it('refuses a missing fixture and a null answer', () => {
        expect(judgeFixtureReadings(all.slice(1)).ok).toBe(false);
        expect(judgeFixtureReadings(all.map((f, i) => (i === 0 ? { ...f, got: null } : f))).ok).toBe(false);
    });
});

describe('searchableText', () => {
    it('drops mention tokens, so a person\'s id never becomes a lexeme', () => {
        expect(searchableText('Ask <@ckuser123> and <@agent:x> today')).toBe('Ask   and   today');
    });

    it('is empty for nothing, whitespace or tokens only', () => {
        expect(searchableText(null)).toBe('');
        expect(searchableText('   ')).toBe('');
        expect(searchableText('<@u1> <@u2>')).toBe('');
    });

    it('caps the text vectorised', () => {
        expect(searchableText('a'.repeat(MAX_VECTORISED_LENGTH + 10))).toHaveLength(MAX_VECTORISED_LENGTH);
    });
});

describe('content ranking', () => {
    it('a description or comment match ranks below every title match, and orders by its rank', () => {
        const titleWords = computeRankScore('login timeout', { type: 'workItem', title: 'Timeout at login', code: 'ISL-1' });
        expect(computeContentScore(1)).toBeLessThan(titleWords);
        expect(computeContentScore(0.2)).toBeGreaterThan(computeContentScore(0.1));
        expect(computeContentScore(Number.NaN)).toBe(computeContentScore(0));
        expect(computeContentScore(5)).toBe(computeContentScore(1));
    });
});

describe('fileNameSearchText', () => {
    it.each([
        ['Отчет_final-v2.PDF', 'Отчет final v2 PDF'],
        ['invoiceMarch.pdf', 'invoice March pdf'],
        ['PDFReport 2026.docx', 'PDF Report 2026 docx'],
    ])('%s: its joined words are found on their own', (name, text) => {
        expect(fileNameSearchText(name)).toBe(text);
    });

    it('is empty for nothing', () => {
        expect(fileNameSearchText(null)).toBe('');
        expect(fileNameSearchText('___')).toBe('');
    });
});

describe('buildSnippet', () => {
    it('a short text is shown whole, folded, without tokens', () => {
        expect(buildSnippet('Ask  <@u1>\nabout the\tlogin', 'login')).toBe('Ask about the login');
    });

    it('a long text is a bounded window around the first match, with ellipses', () => {
        const text = `${'начало '.repeat(40)}проблемът със задачата е в базата ${'край '.repeat(40)}`;
        const snippet = buildSnippet(text, 'задача');
        expect(snippet).toContain('задачата');
        expect(snippet.startsWith('…')).toBe(true);
        expect(snippet.endsWith('…')).toBe(true);
        expect(snippet.length).toBeLessThanOrEqual(SNIPPET_LENGTH + 2);
    });

    it('with no visible match, the start of the text', () => {
        const snippet = buildSnippet('x'.repeat(300), 'missing');
        expect(snippet).toBe(`${'x'.repeat(SNIPPET_LENGTH)}…`);
    });
});
