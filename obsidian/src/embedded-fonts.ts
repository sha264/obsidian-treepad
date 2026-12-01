// The store release build replaces this module with base64-encoded PDF fonts, because the community
// plugin installer downloads only main.js, manifest.json and styles.css. Development builds keep the
// fonts in the plugin's fonts folder so code updates stay small.
export const embeddedFonts: Readonly<Record<string, string>> = {};
