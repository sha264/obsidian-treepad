/**
 * TeX in Markdown (docs/SPEC.md#本文のブロック): `$$…$$` as a block, and `$…$` in text. The common `remark-math`
 * reads `$5 と $10` as a formula and does not end a block at `\end{aligned}$$`, so these are micromark constructs of
 * Treepad's own, built like those of fenced and inline code.
 */
const dollar = 36, backslash = 92;
const isEnding = code => code !== null && code < -2;
const isSpace = code => code !== null && (code < 0 || /\s/.test(String.fromCharCode(code)));
const isDigit = code => code >= 48 && code <= 57;

/**
 * `$…$` on one line: text right inside both dollars, and no digit after the last (Pandoc's rule). Any dollar that cannot
 * end it gives up the formula, so prices are no formula. `$$…$$` among other text may go over lines.
 */
function tokenizeText(effects, ok, nok) {
  let size = 0, previous = null, filled = false, token;
  return start;

  function start(code) {
    effects.enter('mathText');
    effects.enter('mathTextSequence');
    return open(code);
  }
  function open(code) {
    if (code === dollar) {
      effects.consume(code);
      size++;
      return open;
    }
    effects.exit('mathTextSequence');
    if (size > 2 || code === null || (size === 1 && isSpace(code))) return nok(code);
    return between(code);
  }
  function between(code) {
    if (code === null) return nok(code);
    if (isEnding(code)) {
      if (size === 1) return nok(code);
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      return between;
    }
    if (code === dollar) return close(code);
    effects.enter('mathTextData');
    return data(code);
  }
  function data(code) {
    if (code === null || isEnding(code) || code === dollar) {
      effects.exit('mathTextData');
      return between(code);
    }
    effects.consume(code);
    previous = code;
    filled ||= !isSpace(code);
    return code === backslash ? escaped : data;
  }
  // `\$` and `\\` are TeX's own.
  function escaped(code) {
    if (code !== dollar && code !== backslash) return data(code);
    effects.consume(code);
    previous = code;
    return data;
  }
  function close(code) {
    if (size === 1 && isSpace(previous)) return nok(code);
    token = effects.enter('mathTextSequence');
    effects.consume(code);
    return size === 1 ? after : second;
  }
  function second(code) {
    if (code !== dollar) {
      // One dollar in `$$…$$` is text of the formula (`\text{$x$}`).
      token.type = 'mathTextData';
      return data(code);
    }
    effects.consume(code);
    return after;
  }
  function after(code) {
    if (!filled || code === dollar || (size === 1 && isDigit(code))) return nok(code);
    effects.exit('mathTextSequence');
    effects.exit('mathText');
    return ok(code);
  }
}

const closingDollars = {
  partial: true,
  tokenize(effects, ok, nok) {
    return code => {
      effects.enter('mathFlowSequence');
      effects.consume(code);
      return second;
    };
    function second(code) {
      if (code !== dollar) return nok(code);
      effects.consume(code);
      return after;
    }
    function after(code) {
      if (code === dollar) return nok(code);
      effects.exit('mathFlowSequence');
      return rest(code);
    }
    function rest(code) {
      if (code === null || isEnding(code)) return ok(code);
      if (!isSpace(code)) return nok(code);
      effects.enter('whitespace');
      return space(code);
    }
    function space(code) {
      if (code !== null && !isEnding(code) && isSpace(code)) {
        effects.consume(code);
        return space;
      }
      effects.exit('whitespace');
      return code === null || isEnding(code) ? ok(code) : nok(code);
    }
  }
};

/** A further line of the same container: a formula, like fenced code, has no lazy lines. */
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
 * `$$` that starts a line, up to the next `$$` that ends one, blank lines included. One that its container ends first
 * stays open (`closed` false): the tree cannot be edited then, as the rest of the text could be part of it.
 */
function tokenizeFlow(effects, ok, nok) {
  const self = this;
  let size = 0, first = true, flow;
  return start;

  function start(code) {
    flow = effects.enter('mathFlow');
    effects.enter('mathFlowSequence');
    return open(code);
  }
  function open(code) {
    if (code === dollar) {
      effects.consume(code);
      size++;
      return open;
    }
    effects.exit('mathFlowSequence');
    return size === 2 ? line(code) : nok(code);
  }
  function line(code) {
    if (code === null) return end(code);
    if (isEnding(code)) {
      // It interrupts a paragraph; what follows is read once the paragraph has ended.
      if (first && self.interrupt) return ok(code);
      first = false;
      return effects.check(nonLazyLine, next, end)(code);
    }
    if (code === dollar) return effects.attempt(closingDollars, closed, value)(code);
    return value(code);
  }
  function next(code) {
    effects.enter('lineEnding');
    effects.consume(code);
    effects.exit('lineEnding');
    return line;
  }
  function value(code) {
    effects.enter('mathFlowValue');
    return inValue(code, true);
  }
  function inValue(code, start = false) {
    if (code === null || isEnding(code)) {
      effects.exit('mathFlowValue');
      return line(code);
    }
    if (code === dollar && !start) {
      effects.exit('mathFlowValue');
      return line(code);
    }
    // `$$x$$ is text`: the dollars are part of a paragraph.
    if (code === dollar && first) return firstDollar(code);
    effects.consume(code);
    return code === backslash ? escaped : inner;
  }
  function inner(code) {
    return inValue(code);
  }
  function firstDollar(code) {
    effects.consume(code);
    return code => code === dollar ? nok(code) : inValue(code);
  }
  function escaped(code) {
    if (code !== dollar && code !== backslash) return inValue(code);
    effects.consume(code);
    return inner;
  }
  function closed(code) {
    flow.closed = true;
    return end(code);
  }
  function end(code) {
    effects.exit('mathFlow');
    return ok(code);
  }
}

const syntax = {
  flow: {[dollar]: {name: 'mathFlow', concrete: true, tokenize: tokenizeFlow}},
  text: {[dollar]: {
    name: 'mathText', tokenize: tokenizeText,
    previous(code) {
      return code !== dollar || this.events.at(-1)[1].type === 'characterEscape';
    }
  }}
};

// The text of a formula as it is, without what its containers put before its lines.
function addSource(token) {
  const node = this.stack.at(-1);
  node.value += '\n'.repeat(token.start.line - node.line) + this.sliceSerialize(token);
  node.line = token.end.line;
}
function finish(token) {
  const node = this.stack.at(-1);
  delete node.line;
  // The dollars of a block can stand on lines of their own.
  if (node.type === 'math') node.value = node.value.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  // As for code in a table, `\|` is written for a `|` that ends no cell.
  if (this.stack.some(({type}) => type === 'tableCell')) node.value = node.value.replaceAll('\\|', '|');
  this.exit(token);
}

const mdast = {
  enter: {
    mathFlow(token) { this.enter({type: 'math', value: '', closed: token.closed === true, line: token.start.line}, token); },
    mathText(token) { this.enter({type: 'inlineMath', value: '', display: false, line: token.start.line}, token); }
  },
  exit: {
    mathFlowValue: addSource,
    mathFlow: finish,
    mathTextSequence(token) { if (token.end.offset - token.start.offset === 2) this.stack.at(-1).display = true; },
    mathTextData: addSource,
    mathText: finish
  }
};

/** The remark plugin. @this {import('unified').Processor} */
export function remarkTex() {
  const data = /** @type {any} */ (this.data());
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(mdast);
}
