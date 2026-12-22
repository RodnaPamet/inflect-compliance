/**
 * `next-intl` for the PM module's rendered tests whose copy counts things
 * (Islestone module A15): the repository's manual mock words plain
 * parameters only, so this one answers `useTranslations` with the mock's own
 * `createTranslator` over the real English catalogue, ICU plurals included.
 * A translator is the same function for a namespace on every render, as the
 * real hook's is.
 *
 *     jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
 */
type Translator = (key: string, params?: Record<string, unknown>) => string;

export function pmIntlMock() {
    const mock = jest.requireActual('../../__mocks__/next-intl.js') as {
        createTranslator: (input: { locale: string; messages: unknown; namespace: string }) => Translator;
    } & Record<string, unknown>;
    const messages: unknown = jest.requireActual('../../messages/en.json');
    const translators = new Map<string, Translator>();
    return {
        ...mock,
        useTranslations: (namespace: string) => {
            const held = translators.get(namespace);
            if (held) return held;
            const made = mock.createTranslator({ locale: 'en', messages, namespace });
            translators.set(namespace, made);
            return made;
        },
    };
}
