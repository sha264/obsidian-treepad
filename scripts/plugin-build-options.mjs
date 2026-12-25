import {createHash} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {copyFile, mkdir, readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {lookbehindModule, replaceLookbehindLiterals} from './legacy-regexp.mjs';

// PDF fonts ship as separate files in the plugin's fonts folder so that code updates stay small.
export const pluginFontDirectory = 'fonts';

/** Copies the PDF fonts, skipping files that are already identical so file sync does not upload them again. */
export async function copyPluginFonts(root, pluginDirectory) {
  const source = join(root, 'assets', 'pdf-fonts');
  const destination = join(pluginDirectory, pluginFontDirectory);
  await mkdir(destination, {recursive: true});
  const fonts = (await readdir(source)).filter(name => name.endsWith('.ttf.gz'));
  await Promise.all(fonts.map(async name => {
    const [next, current] = await Promise.all([
      readFile(join(source, name)), readFile(join(destination, name)).catch(() => null)
    ]);
    if (!current?.equals(next)) await copyFile(join(source, name), join(destination, name));
  }));
  return fonts;
}

/** SHA-256 of each PDF font. The plugin checks fonts it downloads against these. */
export function pdfFontDigests(root) {
  const source = join(root, 'assets', 'pdf-fonts');
  return Object.fromEntries(readdirSync(source).filter(name => name.endsWith('.ttf.gz')).sort().map(name =>
    [name.slice(0, -'.ttf.gz'.length), createHash('sha256').update(readFileSync(join(source, name))).digest('hex')]));
}

/**
 * The tag of the public repository's GitHub release that holds the PDF fonts. It is named after their digests, so the
 * plugin's own releases carry only the three files the community directory installs, and changed fonts get a release of
 * their own while older plugin versions keep downloading theirs.
 */
export function pdfFontRelease(root) {
  const digests = JSON.stringify(pdfFontDigests(root));
  return `pdf-fonts-${createHash('sha256').update(digests).digest('hex').slice(0, 12)}`;
}

// Obsidian supports iOS releases that cannot parse regular expression lookbehind.
function legacyRegExpPlugin() {
  return {
    name: 'treepad-legacy-regexp',
    setup(build) {
      build.onLoad({filter: lookbehindModule}, async args => {
        const {source, count} = replaceLookbehindLiterals(await readFile(args.path, 'utf8'));
        if (count !== 4) throw new Error(`Expected 4 lookbehind literals in ${args.path}, found ${count}`);
        return {contents: source, loader: 'js'};
      });
    }
  };
}

/** MathJax's default font, which src/math-svg.js replaces with the TeX font, would add its own data to a bundle. */
export const mathFontAlias = {'#default-font/svg/default.js': '@mathjax/mathjax-tex-font/mjs/svg/default.js'};

/** Build options for the plugin. */
export function pluginBuildOptions(root, outdir) {
  const source = join(root, 'obsidian');
  return {
    plugins: [legacyRegExpPlugin()],
    define: {TREEPAD_PDF_FONTS: JSON.stringify(pdfFontDigests(root)), TREEPAD_PDF_FONT_RELEASE: JSON.stringify(pdfFontRelease(root))},
    entryPoints: {main: join(source, 'src/main.ts'), styles: join(source, 'styles.css')},
    bundle: true,
    alias: mathFontAlias,
    external: ['node:path', 'node:fs', 'obsidian', 'electron', '@codemirror/*', '@lezer/*'],
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    outdir,
    legalComments: 'none',
    absWorkingDir: root
  };
}
