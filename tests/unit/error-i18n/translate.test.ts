/**
 * Error messages in the reader's language (#5996): how a message is matched
 * against the dictionary. The dictionary itself is mocked here, so these hold
 * whatever it comes to contain.
 */
jest.mock('@/data/error-i18n/bg', () => ({
    BG_ERROR_SENTENCES: {
        'Control not found': 'Контролата не е намерена',
        'Control {0} not found': 'Контролата {0} не е намерена',
        'Cannot move {0} under {1}': 'Не може {1} да съдържа {0}',
        'Not Found': 'Не е намерено',
        '{0} not found': '{0} не е намерен',
    },
}));

import { translateErrorMessage } from '@/lib/error-i18n/translate';

describe('translateErrorMessage', () => {
    it('translates a fixed sentence', () => {
        expect(translateErrorMessage('bg', 'Control not found')).toBe('Контролата не е намерена');
    });

    it('fills a pattern with the values the message carries', () => {
        expect(translateErrorMessage('bg', 'Control A.5.15 not found')).toBe('Контролата A.5.15 не е намерена');
    });

    it('puts values back by number, whatever order the translation needs', () => {
        expect(translateErrorMessage('bg', 'Cannot move Alpha under Beta')).toBe('Не може Beta да съдържа Alpha');
    });

    it('prefers the more specific pattern', () => {
        // Both `{0} not found` and `Control {0} not found` match; the one with more fixed text wins.
        expect(translateErrorMessage('bg', 'Control X-1 not found')).toBe('Контролата X-1 не е намерена');
        expect(translateErrorMessage('bg', 'Widget not found')).toBe('Widget не е намерен');
    });

    it('keeps a leading code and translates only the sentence', () => {
        expect(translateErrorMessage('bg', 'CONTROL_GONE: Control not found')).toBe('CONTROL_GONE: Контролата не е намерена');
    });

    it('keeps a chain of codes, upper or lower case, ahead of the sentence', () => {
        expect(translateErrorMessage('bg', 'harness_report_refused: REPLAY: Control not found'))
            .toBe('harness_report_refused: REPLAY: Контролата не е намерена');
    });

    it('never translates a message that is only a code', () => {
        expect(translateErrorMessage('bg', 'INVALID_SARIF')).toBe('INVALID_SARIF');
        expect(translateErrorMessage('bg', 'agent_proposal_quarantined')).toBe('agent_proposal_quarantined');
    });

    it('returns a message the dictionary does not know as it is', () => {
        expect(translateErrorMessage('bg', 'Something nobody wrote down')).toBe('Something nobody wrote down');
    });

    it('leaves every message in English for an English reader', () => {
        expect(translateErrorMessage('en', 'Control not found')).toBe('Control not found');
    });
});

import { translatablePart } from '@/lib/error-i18n/message-parts';

describe('translatablePart', () => {
    it('is the sentence after any leading codes', () => {
        expect(translatablePart('MANAGED_AGENTS_OFF: The engine is off.')).toBe('The engine is off.');
    });

    it('is nothing for a message with no words outside its values', () => {
        expect(translatablePart('{0}: {1}')).toBeNull();
        expect(translatablePart('{0}{1}')).toBeNull();
    });
});
