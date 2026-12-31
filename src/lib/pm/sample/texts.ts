/** The sample project in the language it was asked in (Islestone module 8.2). */
import type { SampleLanguage, SampleTexts } from './plan';
import { SAMPLE_BG } from './texts-bg';
import { SAMPLE_EN } from './texts-en';

const TEXTS: Readonly<Record<SampleLanguage, SampleTexts>> = { en: SAMPLE_EN, bg: SAMPLE_BG };

export const sampleTexts = (language: SampleLanguage): SampleTexts => TEXTS[language];
