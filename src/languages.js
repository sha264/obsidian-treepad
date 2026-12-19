// The interface languages, shared by the Web app and the Obsidian plugin. To add one, see docs/DEVELOPMENT.md#表示言語の追加.

/** The languages with translations, as BCP 47 tags. Tag a language by script (zh-Hant, zh-Hans) where it needs one. */
export const languages = Object.freeze(['ja', 'en', 'zh-Hans', 'zh-Hant']);
/** Shown when none of the preferred languages has translations, and for a message a language lacks. */
export const defaultLanguage = 'en';

const formatLocales = {ja: 'ja-JP', en: 'en-US', 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW'};
/** The locale whose dates, numbers and currencies are shown in `language`. */
export const formatLocale = language => formatLocales[language];

function parse(tag) {
  // Some systems add to the tag what BCP 47 does not allow (en-US@posix): the language before it still counts.
  for (const code of [tag, tag?.split('-')[0]]) {
    try {
      const {language, script} = new Intl.Locale(code).maximize();
      return {language, script};
    } catch {}
  }
  return null;
}

/**
 * The language to show for the preferred ones, the first that matches: the same language in the same script (zh-TW is
 * zh-Hant, zh-CN is zh-Hans), or a language registered without a script (ja, en), whatever the region or script.
 *
 * @param {readonly (string | undefined)[]} preferences BCP 47 tags, the most preferred first
 * @param {readonly string[]} [available]
 * @returns {string}
 */
export function resolveLanguage(preferences, available = languages) {
  for (const preference of preferences) {
    const wanted = parse(preference);
    if (!wanted) continue;
    const sameLanguage = available.filter(code => parse(code)?.language === wanted.language);
    const match = sameLanguage.find(code => parse(code)?.script === wanted.script)
      ?? sameLanguage.find(code => !code.includes('-'));
    if (match) return match;
  }
  return defaultLanguage;
}
