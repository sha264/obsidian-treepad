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

/** Returns the source of the embedded-fonts module for the store release, which cannot deliver the fonts folder. */
export async function embeddedFontsModule(root) {
  const source = join(root, 'assets', 'pdf-fonts');
  const fonts = (await readdir(source)).filter(name => name.endsWith('.ttf.gz')).sort();
  const entries = await Promise.all(fonts.map(async name =>
    `  ${JSON.stringify(name.slice(0, -'.ttf.gz'.length))}: ${JSON.stringify((await readFile(join(source, name))).toString('base64'))}`));
  return `export const embeddedFonts = {\n${entries.join(',\n')}\n};\n`;
}

function embedFontsPlugin(root) {
  return {
    name: 'treepad-embedded-fonts',
    setup(build) {
      const module = join(root, 'obsidian', 'src', 'embedded-fonts.ts');
      build.onLoad({filter: /[\\/]embedded-fonts\.ts$/}, async args =>
        args.path === module ? {contents: await embeddedFontsModule(root), loader: 'js'} : undefined);
    }
  };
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

/** Build options for the plugin. `release` embeds the PDF fonts for the community plugin store. */
export function pluginBuildOptions(root, outdir, {release = false} = {}) {
  const source = join(root, 'obsidian');
  return {
    plugins: [legacyRegExpPlugin(), ...(release ? [embedFontsPlugin(root)] : [])],
    entryPoints: {main: join(source, 'src/main.ts'), styles: join(source, 'styles.css')},
    bundle: true,
    external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*'],
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    outdir,
    legalComments: 'none',
    absWorkingDir: root
  };
}
