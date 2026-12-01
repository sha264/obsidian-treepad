// Safari before iOS 16.4 cannot parse regular expression lookbehind, so a single literal makes a whole
// bundle fail to load. The GFM autolink literal extension is the only dependency that uses it. This turns
// those literals into regular expressions built at run time; where construction fails, the pattern never
// matches, so bare URLs and email addresses stay plain text and everything else keeps working.
// https://docs.obsidian.md/Plugins/Getting+started/Mobile+development#Lookbehind+in+regular+expressions

export const lookbehindModule = /[\\/]mdast-util-gfm-autolink-literal[\\/]lib[\\/]index\.js$/;

const helper = 'function treepadLookbehind(source, flags) {\n' +
  '  try { return new RegExp(source, flags); } catch { return new RegExp("(?!)", flags); }\n}\n';

/** Returns the end index (after the flags) of the regular expression literal that starts at `start`. */
function literalEnd(source, start) {
  let inClass = false;
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index];
    if (char === '\\') index++;
    else if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) {
      let end = index + 1;
      while (/[a-z]/.test(source[end] ?? '')) end++;
      return {body: source.slice(start + 1, index), flags: source.slice(index + 1, end), end};
    }
    else if (char === '\n') break;
  }
  throw new Error(`Unterminated regular expression at ${start}`);
}

/** Rewrites every lookbehind regular expression literal in `source`. Returns the source and the count. */
export function replaceLookbehindLiterals(source) {
  let output = '', last = 0, count = 0;
  for (let start = source.indexOf('/(?<'); start !== -1; start = source.indexOf('/(?<', last)) {
    if (!/[=!]/.test(source[start + 4])) { output += source.slice(last, start + 4); last = start + 4; continue; }
    const {body, flags, end} = literalEnd(source, start);
    output += source.slice(last, start) + `treepadLookbehind(${JSON.stringify(body)}, ${JSON.stringify(flags)})`;
    last = end;
    count++;
  }
  return {source: count ? helper + output + source.slice(last) : source, count};
}
