/**
 * Obsidian's own Markdown (docs/SPEC.md#obsidian特有の記法), read only for the Obsidian plugin: highlights, comments,
 * block ids, callouts, inline footnotes and other task states. Like TeX (math-syntax.js) these are micromark
 * constructs, so none of them starts in code, a formula or an escape. The rules are those of Obsidian's reading view.
 */
import {splice} from 'micromark-util-chunked';
import {resolveAll} from 'micromark-util-resolve-all';

const percent = 37, equals = 61, caret = 94, open = 91, close = 93, backslash = 92, dash = 45;
const isEnding = code => code !== null && code < -2;
const isSpace = code => code !== null && (code < 0 || /\s/.test(String.fromCharCode(code)));
// `*`, `_`, `~`, `=` and brackets, which open or close a span.
const isSpanSign = code => [42, 95, 126, equals, open, close].includes(code);
const isIdCharacter = code => code !== null && (code === dash || (code > 0 && /[a-z\d]/i.test(String.fromCharCode(code))));

/** `==text==`: no space right inside. Pairs are found like those of `~~`, with exactly two signs on each side. */
const highlight = {
  name: 'obsidianHighlight',
  tokenize(effects, ok, nok) {
    const {previous} = this;
    return code => {
      effects.enter('highlightSequenceTemporary');
      effects.consume(code);
      return second;
    };
    function second(code) {
      if (code !== equals) return nok(code);
      effects.consume(code);
      return after;
    }
    function after(code) {
      const token = effects.exit('highlightSequenceTemporary');
      token._open = code !== null && !isSpace(code);
      token._close = previous !== null && !isSpace(previous);
      return ok(code);
    }
  },
  resolveAll(events, context) {
    for (let index = 0; index < events.length; index++) {
      const [kind, closer] = events[index];
      if (kind !== 'enter' || closer.type !== 'highlightSequenceTemporary' || !closer._close) continue;
      for (let from = index - 1; from >= 0; from--) {
        const [side, opener] = events[from];
        if (side !== 'exit' || opener.type !== 'highlightSequenceTemporary' || !opener._open || opener.end.offset === closer.start.offset) continue;
        opener.type = closer.type = 'highlightSequence';
        const whole = {type: 'highlight', start: {...opener.start}, end: {...closer.end}};
        const next = [['enter', whole, context], ['enter', opener, context], ['exit', opener, context]];
        // What is left unpaired inside becomes text, so spans never cross.
        splice(next, next.length, 0, resolveAll(context.parser.constructs.insideSpan.null, events.slice(from + 1, index), context));
        splice(next, next.length, 0, [['enter', closer, context], ['exit', closer, context], ['exit', whole, context]]);
        splice(events, from - 1, index - from + 3, next);
        index = from + next.length - 2;
        break;
      }
    }
    for (const [, token] of events) if (token.type === 'highlightSequenceTemporary') token.type = 'data';
    return events;
  }
};

/** `%%…%%` on one line. */
const comment = {
  name: 'obsidianComment',
  tokenize(effects, ok, nok) {
    return code => {
      effects.enter('comment');
      effects.consume(code);
      return second;
    };
    function second(code) {
      if (code !== percent) return nok(code);
      effects.consume(code);
      return inside;
    }
    function inside(code) {
      if (code === null || isEnding(code)) return nok(code);
      effects.consume(code);
      return code === percent ? end : inside;
    }
    function end(code) {
      if (code !== percent) return inside(code);
      effects.consume(code);
      effects.exit('comment');
      return ok;
    }
  }
};

/** A further line of the same container, as for formulas. */
const nonLazyLine = {
  partial: true,
  tokenize(effects, ok, nok) {
    const self = this;
    return code => {
      if (code === null) return nok(code);
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return next => self.parser.lazy[self.now().line] ? nok(next) : ok(next);
    };
  }
};

/**
 * A line that starts with `%%` and does not end the comment itself, up to the next `%%`, blank lines included. One that
 * never ends, or with text after its end on the same line, is not `closed`: the tree cannot be edited then.
 */
const commentBlock = {
  name: 'obsidianCommentBlock', concrete: true,
  tokenize(effects, ok, nok) {
    const self = this;
    let first = true, block;
    return code => {
      block = effects.enter('commentBlock');
      effects.enter('commentBlockValue');
      effects.consume(code);
      return second;
    };
    function second(code) {
      if (code !== percent) return nok(code);
      effects.consume(code);
      return value;
    }
    function value(code) {
      if (code === null || isEnding(code)) {
        effects.exit('commentBlockValue');
        return line(code);
      }
      effects.consume(code);
      return code === percent ? end : value;
    }
    function end(code) {
      if (code !== percent) return value(code);
      if (first) return nok(code);
      effects.consume(code);
      block.closed = true;
      return rest;
    }
    function rest(code) {
      if (code === null || isEnding(code)) {
        effects.exit('commentBlockValue');
        return finish(code);
      }
      if (!isSpace(code)) block.closed = false;
      effects.consume(code);
      return rest;
    }
    function line(code) {
      if (code === null) return finish(code);
      // It interrupts a paragraph; what follows is read once the paragraph has ended.
      if (first && self.interrupt) return ok(code);
      first = false;
      return effects.check(nonLazyLine, next, finish)(code);
    }
    function next(code) {
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return start;
    }
    function start(code) {
      if (code === null || isEnding(code)) return line(code);
      effects.enter('commentBlockValue');
      return value(code);
    }
    function finish(code) {
      effects.exit('commentBlock');
      return ok(code);
    }
  }
};

/**
 * `^id` after a space or at the start of a line or a span. Whether it is at the end of its text shows only in the finished
 * tree (isBlockId).
 */
const blockId = {
  name: 'obsidianBlockId',
  tokenize(effects, ok, nok) {
    const {previous} = this;
    let filled = false;
    return code => {
      if (previous !== null && !isSpace(previous) && !isSpanSign(previous)) return nok(code);
      effects.enter('blockId').spaced = previous === null || isSpace(previous);
      effects.consume(code);
      return id;
    };
    function id(code) {
      if (isIdCharacter(code)) {
        filled = true;
        effects.consume(code);
        return id;
      }
      if (!filled || (code !== null && !isSpace(code) && !isSpanSign(code))) return nok(code);
      effects.exit('blockId');
      return ok(code);
    }
  }
};

/** `^[text]`, with Markdown inside. */
const inlineFootnote = {
  name: 'obsidianInlineFootnote',
  tokenize(effects, ok, nok) {
    let depth = 0;
    return code => {
      effects.enter('inlineFootnote');
      effects.enter('inlineFootnoteMarker');
      effects.consume(code);
      return bracket;
    };
    function bracket(code) {
      if (code !== open) return nok(code);
      effects.consume(code);
      effects.exit('inlineFootnoteMarker');
      return first;
    }
    function first(code) {
      if (code === null) return nok(code);
      if (code === close) {
        effects.enter('inlineFootnoteMarker');
        effects.consume(code);
        effects.exit('inlineFootnoteMarker');
        effects.exit('inlineFootnote');
        return ok;
      }
      effects.enter('inlineFootnoteText', {contentType: 'text'});
      return text(code);
    }
    function text(code) {
      if (code === null) return nok(code);
      if (code === close && !depth) {
        effects.exit('inlineFootnoteText');
        effects.enter('inlineFootnoteMarker');
        effects.consume(code);
        effects.exit('inlineFootnoteMarker');
        effects.exit('inlineFootnote');
        return ok;
      }
      if (code === open) depth++;
      if (code === close) depth--;
      effects.consume(code);
      return code === backslash ? escaped : text;
    }
    function escaped(code) {
      if (code !== open && code !== close && code !== backslash) return text(code);
      effects.consume(code);
      return text;
    }
  }
};

/**
 * `[/]` and the like at the start of a list item: any one character is a task, done unless it is a space. (One beyond the
 * basic plane, such as an emoji, is two for Obsidian.) Without text it is one too, as `[ ]` and `[x]` are in Treepad.
 */
const task = {
  name: 'obsidianTask',
  tokenize(effects, ok, nok) {
    const self = this;
    return code => {
      if (self.previous !== null || !self._gfmTasklistFirstContentOfListItem) return nok(code);
      effects.enter('taskListCheck');
      effects.enter('taskListCheckMarker');
      effects.consume(code);
      effects.exit('taskListCheckMarker');
      return state;
    };
    function state(code) {
      // GFM reads `[ ]` and `[x]`.
      if (code === null || isSpace(code) || code === close || code === 88 || code === 120) return nok(code);
      effects.enter('taskListCheckValueChecked');
      effects.consume(code);
      return end;
    }
    function end(code) {
      if (code !== close) return nok(code);
      effects.exit('taskListCheckValueChecked');
      effects.enter('taskListCheckMarker');
      effects.consume(code);
      effects.exit('taskListCheckMarker');
      effects.exit('taskListCheck');
      return after;
    }
    function after(code) {
      return code === null || (isSpace(code) && !isEnding(code)) ? ok(code) : nok(code);
    }
  }
};

const syntax = {
  flow: {[percent]: commentBlock},
  text: {[percent]: comment, [equals]: highlight, [caret]: [blockId, inlineFootnote], [open]: task},
  insideSpan: {null: [highlight]},
  attentionMarkers: {null: [equals]}
};

const highlightColors = new Map([['🔴', 'red'], ['🟠', 'orange'], ['🟡', 'yellow'], ['🟢', 'green'], ['🔵', 'blue'], ['🟣', 'purple']]);
const calloutStart = /^\[!([^\]\n]+)\]([+-]?)(?:[ \t]+|(?=\n)|$)/;

const spans = new Set(['strong', 'emphasis', 'delete', 'highlight', 'link', 'linkReference']);

/** Whether the `^id` at `index` is the id of `block`: it ends a span, the block, or the title of a callout. */
function isBlockId(parent, index, block) {
  const node = parent.children[index], {end} = node.position;
  // The spaces that end a heading or a cell are no more than that.
  const next = parent.children[index + 1]?.type === 'text' && index + 2 === parent.children.length && parent === block
    && block.type !== 'paragraph' && !parent.children[index + 1].value.trim() ? undefined : parent.children[index + 1];
  if (!block || (index && !node.spaced)) return false;
  if (!next) return spans.has(parent.type) || (parent === block && (block.type !== 'paragraph' || end.offset === block.position.end.offset));
  return Boolean(block.calloutTitle) && parent === block && next.type === 'text' && next.value.startsWith('\n')
    && next.position.start.offset === end.offset
    && !parent.children.slice(0, index).some(({type, value}) => type === 'break' || value?.includes('\n'));
}

/** Joins texts that follow each other, as they are without the signs that turned out to be text. */
function joinTexts(parent) {
  parent.children = parent.children.reduce((joined, node) => {
    const last = joined.at(-1);
    if (last?.type === 'text' && node.type === 'text' && last.position.end.offset === node.position.start.offset) {
      last.value += node.value;
      last.position = {...last.position, end: node.position.end};
    } else joined.push(node);
    return joined;
  }, []);
}

/** Reads what depends on the finished tree. Positions stay those of the source. */
function finishTree(tree) {
  const visit = (parent, block) => {
    let texts = false;
    parent.children?.forEach((node, index) => {
      if (node.type === 'blockId') {
        if (isBlockId(parent, index, block)) {
          // The space or line break before it goes with it.
          const before = parent.children[index - 1];
          if (before?.type === 'text') before.value = before.value.trimEnd();
        } else {
          node.type = 'text';
          texts = true;
        }
        delete node.spaced;
        return;
      }
      if (node.type === 'highlight') {
        const text = node.children[0];
        const emoji = text?.type === 'text' ? String.fromCodePoint(text.value.codePointAt(0) ?? 32) : '';
        if (highlightColors.has(emoji)) {
          node.color = highlightColors.get(emoji);
          text.value = text.value.slice(emoji.length);
        }
      }
      if (node.type === 'blockquote') {
        // Obsidian looks for the marker in the source, so an escape or a second space before it makes it text.
        const title = node.children[0], text = title?.children?.[0];
        const near = title && title.position.start.offset - node.position.start.offset <= 2;
        const found = near && title.source ? calloutStart.exec(title.source) : null;
        const shown = found && text?.type === 'text' ? calloutStart.exec(text.value) : null;
        const [name, ...metadata] = found?.[1].split('|') ?? [];
        if (shown && name?.trim()) {
          node.callout = {type: name.trim().toLowerCase(), metadata: metadata.join('|').trim(), fold: found[2], marker: shown[0].length};
          title.calloutTitle = true;
        }
      }
      delete node.source;
      visit(node, ['paragraph', 'heading', 'tableCell'].includes(node.type) ? node : node.type === 'inlineFootnote' ? null : block);
      delete node.calloutTitle;
    });
    if (texts) joinTexts(parent);
  };
  visit(tree, null);
}

const literal = type => function enter(token) { this.enter({type, value: this.sliceSerialize(token)}, token); };
function exit(token) { this.exit(token); }
const mdast = {
  canContainEols: ['highlight', 'inlineFootnote'],
  transforms: [finishTree],
  enter: {
    highlight(token) { this.enter({type: 'highlight', children: []}, token); },
    comment: literal('inlineComment'),
    blockId(token) { this.enter({type: 'blockId', value: this.sliceSerialize(token), spaced: token.spaced}, token); },
    paragraph(token) {
      const line = this.sliceSerialize(token).split(/\r?\n/, 1)[0];
      this.enter({type: 'paragraph', children: [], ...(line.startsWith('[!') && {source: line})}, token);
    },
    inlineFootnote(token) { this.enter({type: 'inlineFootnote', children: []}, token); },
    commentBlock(token) { this.enter({type: 'comment', value: '', closed: token.closed === true, line: token.start.line}, token); }
  },
  exit: {
    highlight: exit, comment: exit, blockId: exit, inlineFootnote: exit,
    commentBlockValue(token) {
      const node = this.stack.at(-1);
      node.value += '\n'.repeat(token.start.line - node.line) + this.sliceSerialize(token);
      node.line = token.end.line;
    },
    commentBlock(token) {
      delete this.stack.at(-1).line;
      this.exit(token);
    }
  }
};

/** The remark plugin. @this {import('unified').Processor} */
export function remarkObsidian() {
  const data = /** @type {any} */ (this.data());
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(mdast);
}

/** Where a block's text ends before the `^id` that ends it, or the whole length without one. @param {string} text */
export const blockIdStart = text => /(?:[ \t]*\r?\n[ \t>]*|[ \t]+)\^[a-z\d-]+$/i.exec(text)?.index ?? text.length;
/** Whether a text is nothing but a `^id`. @param {string} text */
export const isOnlyBlockId = text => /^\s*\^[a-z\d-]+\s*$/i.test(text);
