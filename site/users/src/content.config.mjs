import { defineCollection } from 'astro:content';
import { docsLoader, i18nLoader } from '@astrojs/starlight/loaders';
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema';

export const collections = {
    docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
    // The site's own words (search, menus, notices) in Bulgarian. Starlight
    // ships them in many languages and Bulgarian is not one, so a key missing
    // from src/content/i18n/bg.json shows in English.
    i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
