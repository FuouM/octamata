// The top-level declarations of a TypeScript file, read with the scanner of the `typescript` package. It does not
// type-check. `pve index` lists the exported declarations of the engine with it, and `pve dupes` compares the
// declarations of a project with them. Each declaration has a fingerprint: its tokens, with local names replaced
// by the order of their first use. GLSL functions in template literals get a fingerprint too.
import { createScanner, getLeadingCommentRanges } from 'typescript/unstable/ast/scanner';
import { LanguageVariant, SyntaxKind as K } from 'typescript/unstable/ast';

export interface Token {
  kind: K;
  start: number;
  end: number;
  /** Start of the trivia before the token (comments, white space). */
  full: number;
  /** A line break comes before the token. */
  nl: boolean;
}

export type DeclKind = 'function' | 'class' | 'const' | 'type' | 're-export';

export interface Decl {
  name: string;
  kind: DeclKind;
  exported: boolean;
  /** 1-based line of the name. */
  line: number;
  /** Compact one-line signature: `lerp(a: number, b: number, t: number)`, `class Rig extends Base`. */
  sig: string;
  /** The first sentence of the doc comment. */
  doc?: string;
  /** Public members of a class, or the keys of an object literal. */
  members: string[];
  /** The value is a function (a function declaration, an arrow or a function expression). */
  fn: boolean;
  /** Normalized tokens of the parameters and the body (or of the value). */
  fp: string[];
  /** Source offsets of the whole statement. */
  start: number;
  end: number;
}

export interface GlslFn {
  name: string;
  line: number;
  /** `float hash12(vec2 p)`. */
  sig: string;
  /** Tokens of the parameters and the body, without comments and white space. */
  fp: string[];
  /** The top-level declaration whose value holds the GLSL text. */
  owner?: string;
}

export interface FileScan {
  /** The first comment block of the file. */
  header: string;
  decls: Decl[];
  glsl: GlslFn[];
}

/** Tokens after which an expression can end. A `/` after one of them divides, else it starts a regular expression. */
const ENDS_EXPR = new Set<K>([
  K.Identifier, K.PrivateIdentifier, K.NumericLiteral, K.BigIntLiteral, K.StringLiteral, K.NoSubstitutionTemplateLiteral,
  K.TemplateTail, K.RegularExpressionLiteral, K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken, K.ThisKeyword,
  K.SuperKeyword, K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.PlusPlusToken, K.MinusMinusToken,
]);
/** Words that continue an expression on the next line. Every other word at the start of a line starts a statement. */
const CONTINUES = new Set<K>([K.AsKeyword, K.SatisfiesKeyword, K.InKeyword, K.InstanceOfKeyword, K.OfKeyword]);
const OPEN = new Set<K>([K.OpenParenToken, K.OpenBracketToken, K.OpenBraceToken]);
const CLOSE = new Set<K>([K.CloseParenToken, K.CloseBracketToken, K.CloseBraceToken]);
const TEMPLATE = new Set<K>([K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail]);
/** A `{` after one of these starts a type literal, not a function body. */
const TYPE_BEFORE_BRACE = new Set<K>([K.ColonToken, K.LessThanToken, K.CommaToken, K.BarToken, K.AmpersandToken, K.OpenParenToken, K.EqualsGreaterThanToken, K.OpenBracketToken, K.QuestionToken]);
const SKIP_MODIFIERS = new Set<K>([K.DeclareKeyword, K.AbstractKeyword, K.AsyncKeyword]);
const MEMBER_MODIFIERS = new Set<K>([K.PublicKeyword, K.StaticKeyword, K.ReadonlyKeyword, K.OverrideKeyword, K.AsyncKeyword, K.DeclareKeyword, K.AbstractKeyword, K.AccessorKeyword]);
/** Names that keep their text in a fingerprint: globals, not local names. */
const GLOBALS = new Set([
  'Math', 'Number', 'Array', 'Object', 'String', 'Boolean', 'JSON', 'Map', 'Set', 'WeakMap', 'Symbol', 'Promise', 'Error',
  'Infinity', 'NaN', 'undefined', 'BigInt', 'Date', 'RegExp', 'ArrayBuffer', 'DataView', 'console', 'globalThis', 'THREE',
  'Float32Array', 'Float64Array', 'Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Uint32Array', 'Int8Array', 'Int16Array', 'Int32Array',
]);
const DOC_MAX = 110;
const SIG_MAX = 150;
const HEADER_MAX = 240;

const isWord = (k: K) => k >= K.Identifier;

/** The tokens of a source text. Regular expressions and template literals come as one token each part. */
export function tokenize(src: string): Token[] {
  const sc = createScanner(true, LanguageVariant.Standard, src);
  const out: Token[] = [];
  // one entry per open template literal: the number of `{` open inside its current `${ }`
  const tpl: number[] = [];
  for (;;) {
    let kind = sc.scan();
    if (kind === K.EndOfFile) break;
    const prev = out[out.length - 1];
    if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && !(prev && ENDS_EXPR.has(prev.kind))) {
      kind = sc.reScanSlashToken();
    } else if (kind === K.OpenBraceToken && tpl.length) {
      tpl[tpl.length - 1]!++;
    } else if (kind === K.CloseBraceToken && tpl.length) {
      if (tpl[tpl.length - 1] === 0) {
        kind = sc.reScanTemplateToken(false);
        if (kind === K.TemplateTail) tpl.pop();
      } else tpl[tpl.length - 1]!--;
    }
    if (kind === K.TemplateHead) tpl.push(0);
    out.push({ kind, start: sc.getTokenStart(), end: sc.getTokenEnd(), full: sc.getTokenFullStart(), nl: sc.hasPrecedingLineBreak() });
  }
  return out;
}

/** The text of a template part without its delimiters (`` ` ``, `${`, `}`). */
export function templateText(src: string, t: Token): string {
  const tail = t.kind === K.TemplateHead || t.kind === K.TemplateMiddle ? 2 : 1;
  return src.slice(t.start + 1, t.end - tail);
}

/** 1-based line of each offset, by binary search in the line starts. */
function lineIndex(src: string): (pos: number) => number {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
  return (pos) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** The first sentence of a comment text, on one line. */
export function sentence(text: string, max = DOC_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = flat.match(/^.*?(?<!\b(?:e\.g|i\.e|etc|vs))[.!?](?=\s|$)/);
  const s = m ? m[0] : flat;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const collapse = (s: string, max = SIG_MAX) => {
  const flat = s.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/,? \)/g, ')').replace(/,\)/g, ')').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** A comment without its markers: `//`, `/**`, `*`, `*\/`. */
function commentText(raw: string): string {
  if (raw.startsWith('//')) return raw.slice(2).trim();
  return raw.replace(/^\/\*\*?/, '').replace(/\*\/$/, '').split('\n').map((l) => l.replace(/^\s*\*\s?/, '')).join('\n').trim();
}

/** A section banner such as `// ---- easing ----` is no doc. */
const isBanner = (text: string) => /^[-=─*#~]{2,}/.test(text);

export class SourceFile {
  readonly toks: Token[];
  readonly line: (pos: number) => number;
  /** Index of the matching close token of each open token. */
  private readonly close = new Map<number, number>();

  constructor(readonly src: string) {
    this.toks = tokenize(src);
    this.line = lineIndex(src);
    const stack: number[] = [];
    this.toks.forEach((t, i) => {
      if (OPEN.has(t.kind)) stack.push(i);
      else if (CLOSE.has(t.kind) && stack.length) this.close.set(stack.pop()!, i);
    });
  }

  kind(i: number): K | undefined {
    return this.toks[i]?.kind;
  }

  text(i: number): string {
    const t = this.toks[i];
    return t ? this.src.slice(t.start, t.end) : '';
  }

  /** The source text from the start of token a to the end of token b - 1 (no trivia after it). */
  span(a: number, b: number): string {
    const last = this.toks[Math.min(b, this.toks.length) - 1];
    return last && b > a ? this.src.slice(this.toks[a]!.start, last.end) : '';
  }

  /** Index of the token that closes the open token at i (the last token when it does not close). */
  match(i: number): number {
    return this.close.get(i) ?? this.toks.length - 1;
  }

  /** Index of the first token at depth 0 from i on that is of the kind, or of a token after `to` (exclusive end). */
  find(i: number, kind: K, to = this.toks.length): number {
    for (let j = i; j < to; j++) {
      const k = this.toks[j]!.kind;
      if (k === kind) return j;
      if (OPEN.has(k)) j = this.match(j);
    }
    return to;
  }

  /**
   * Index of the last token of the statement that starts at i (with its `;` when it has one). The statement ends
   * at a `;` at depth 0, or by automatic semicolon insertion: before a word at the start of a line that follows
   * a token that can end an expression.
   */
  statementEnd(i: number, to = this.toks.length): number {
    for (let j = i; j < to; j++) {
      const t = this.toks[j]!;
      if (j > i && t.nl && isWord(t.kind) && !CONTINUES.has(t.kind) && ENDS_EXPR.has(this.toks[j - 1]!.kind)) return j - 1;
      if (t.kind === K.SemicolonToken) return j;
      if (OPEN.has(t.kind)) j = this.match(j);
    }
    return to - 1;
  }

  /** Index of the `{` of the body after a parameter list that ends at token i (`)`), or of the `;` of an overload. */
  bodyStart(i: number, to = this.toks.length): number {
    for (let j = i + 1; j < to; j++) {
      const k = this.toks[j]!.kind;
      if (k === K.SemicolonToken) return j;
      if (k === K.OpenBraceToken && !TYPE_BEFORE_BRACE.has(this.toks[j - 1]!.kind)) return j;
      if (OPEN.has(k)) j = this.match(j);
    }
    return to;
  }

  /** The doc comment right before token i: a `/** *\/` block, or `//` lines that end on the line before. */
  docBefore(i: number): string | undefined {
    const t = this.toks[i]!;
    const ranges = getLeadingCommentRanges(this.src, t.full) ?? [];
    if (!ranges.length) return undefined;
    const last = ranges[ranges.length - 1]!;
    if (this.line(last.end) < this.line(t.start) - 1) return undefined;
    let text: string;
    if (this.src.startsWith('/**', last.pos)) text = commentText(this.src.slice(last.pos, last.end));
    else {
      const lines: string[] = [];
      let k = ranges.length - 1;
      let at = this.line(t.start) - 1;
      while (k >= 0 && this.src.startsWith('//', ranges[k]!.pos) && this.line(ranges[k]!.pos) === at) {
        lines.unshift(commentText(this.src.slice(ranges[k]!.pos, ranges[k]!.end)));
        k--;
        at--;
      }
      text = lines.join(' ');
    }
    if (!text || isBanner(text)) return undefined;
    return sentence(text);
  }

  /**
   * Normalized tokens from token a to token b (inclusive): local names become `$0`, `$1`, ... in the order of
   * their first use. Property names, globals, keywords, punctuation and numbers keep their text. A string keeps
   * its first 24 characters. A template part becomes `T`.
   */
  fingerprint(a: number, b: number): string[] {
    const names = new Map<string, string>();
    const out: string[] = [];
    for (let j = a; j <= b && j < this.toks.length; j++) {
      const t = this.toks[j]!;
      const text = this.src.slice(t.start, t.end);
      const prev = this.toks[j - 1]?.kind;
      if (t.kind === K.Identifier || t.kind === K.PrivateIdentifier) {
        if (prev === K.DotToken || prev === K.QuestionDotToken || GLOBALS.has(text)) out.push(text);
        else {
          let n = names.get(text);
          if (n === undefined) names.set(text, (n = `$${names.size}`));
          out.push(n);
        }
      } else if (t.kind === K.NumericLiteral) {
        const v = Number(text.replaceAll('_', ''));
        out.push(Number.isFinite(v) ? String(v) : text);
      } else if (t.kind === K.StringLiteral) out.push(`S:${text.slice(1, -1).slice(0, 24)}`);
      else if (TEMPLATE.has(t.kind)) out.push('T');
      else out.push(text);
    }
    return out;
  }
}

/** The public members of a class body from `{` at b to `}` at e: `name()` for methods, `name` for fields. */
function classMembers(f: SourceFile, b: number, e: number): string[] {
  const out: string[] = [];
  let j = b + 1;
  while (j < e) {
    if (f.kind(j) === K.SemicolonToken) { j++; continue; }
    const start = j;
    let hidden = false;
    while (j < e && (MEMBER_MODIFIERS.has(f.kind(j)!) || f.kind(j) === K.PrivateKeyword || f.kind(j) === K.ProtectedKeyword)) {
      if (f.kind(j) === K.PrivateKeyword || f.kind(j) === K.ProtectedKeyword) hidden = true;
      j++;
    }
    // get/set: a modifier when a name follows. An accessor reads as a field.
    const accessor = (f.kind(j) === K.GetKeyword || f.kind(j) === K.SetKeyword) && f.kind(j + 1) !== K.OpenParenToken;
    if (accessor) j++;
    const nameTok = j;
    const name = f.text(nameTok);
    if (f.kind(nameTok) === K.PrivateIdentifier || f.kind(nameTok) === K.OpenBracketToken || name === 'constructor') hidden = true;
    const method = f.kind(nameTok + 1) === K.OpenParenToken || f.kind(nameTok + 1) === K.LessThanToken
      || (f.kind(nameTok + 1) === K.QuestionToken && f.kind(nameTok + 2) === K.OpenParenToken);
    if (method) {
      const p = f.find(nameTok, K.OpenParenToken, e);
      const body = f.bodyStart(f.match(p), e);
      j = f.kind(body) === K.OpenBraceToken ? f.match(body) + 1 : body + 1;
    } else {
      j = f.statementEnd(nameTok, e) + 1;
    }
    if (!hidden && isWord(f.kind(nameTok)!)) {
      const label = method && !accessor ? `${name}()` : name;
      if (!out.includes(label)) out.push(label);
    }
    if (j <= start) j = start + 1;
  }
  return out;
}

/** The signature of an arrow or function value that starts at token v: `(a: number, b: number): number`. */
function fnSig(f: SourceFile, v: number, end: number): string | undefined {
  let j = v;
  if (f.kind(j) === K.AsyncKeyword) j++;
  if (f.kind(j) === K.FunctionKeyword) {
    const p = f.find(j, K.OpenParenToken, end + 1);
    if (p > end) return undefined;
    return f.span(p, f.bodyStart(f.match(p), end + 1));
  }
  if (f.kind(j) === K.Identifier && f.kind(j + 1) === K.EqualsGreaterThanToken) return `(${f.text(j)})`;
  if (f.kind(j) !== K.OpenParenToken && f.kind(j) !== K.LessThanToken) return undefined;
  const arrow = f.find(j, K.EqualsGreaterThanToken, end + 1);
  if (arrow > end) return undefined;
  return f.span(j, arrow);
}

/** The keys of an object literal from `{` at b to `}` at e, and the function members as declarations. */
function objectMembers(f: SourceFile, owner: string, exported: boolean, b: number, e: number, out: Decl[]): string[] {
  const keys: string[] = [];
  let j = b + 1;
  while (j < e) {
    const end = f.find(j, K.CommaToken, e);
    let k = j;
    if (f.kind(k) === K.AsyncKeyword && f.kind(k + 1) !== K.ColonToken && f.kind(k + 1) !== K.OpenParenToken) k++;
    if (isWord(f.kind(k)!) || f.kind(k) === K.StringLiteral) {
      const key = f.kind(k) === K.StringLiteral ? f.text(k).slice(1, -1) : f.text(k);
      keys.push(key);
      let sig: string | undefined, from = -1;
      if (f.kind(k + 1) === K.ColonToken) {
        sig = fnSig(f, k + 2, end - 1);
        from = k + 2;
      } else if (f.kind(k + 1) === K.OpenParenToken) {
        sig = f.span(k + 1, f.bodyStart(f.match(k + 1), end));
        from = k + 1;
      }
      if (sig !== undefined) {
        const t = f.toks[k]!;
        out.push({
          name: `${owner}.${key}`, kind: 'function', exported, line: f.line(t.start), sig: collapse(`${owner}.${key}${sig}`),
          doc: f.docBefore(k), members: [], fn: true, fp: f.fingerprint(from, end - 1), start: t.start, end: f.toks[end - 1]!.end,
        });
      }
    }
    j = end + 1;
  }
  return keys;
}

/** The top-level declarations of a source file. Object literal members that are functions come as `obj.key`. */
export function scanDecls(f: SourceFile): Decl[] {
  const out: Decl[] = [];
  const n = f.toks.length;
  let i = 0;
  while (i < n) {
    const s = i;
    let exported = false;
    if (f.kind(i) === K.ExportKeyword) {
      exported = true;
      i++;
      if (f.kind(i) === K.DefaultKeyword) i++;
    }
    while (SKIP_MODIFIERS.has(f.kind(i)!)) i++;
    const k = f.kind(i);
    const doc = () => f.docBefore(s);
    if (k === K.FunctionKeyword) {
      let nm = i + 1;
      if (f.kind(nm) === K.AsteriskToken) nm++;
      const named = f.kind(nm) === K.Identifier;
      const p = f.find(i, K.OpenParenToken);
      const body = f.bodyStart(f.match(p));
      if (f.kind(body) === K.OpenBraceToken) {
        const end = f.match(body);
        const name = named ? f.text(nm) : 'default';
        out.push({
          name, kind: 'function', exported, line: f.line(f.toks[named ? nm : i]!.start), sig: collapse(`${name}${f.span(named ? nm + 1 : p, body)}`),
          doc: doc(), members: [], fn: true, fp: f.fingerprint(p, end), start: f.toks[s]!.start, end: f.toks[end]!.end,
        });
        i = end + 1;
      } else i = body + 1;
      continue;
    }
    if (k === K.ClassKeyword) {
      const named = f.kind(i + 1) === K.Identifier;
      const b = f.find(i, K.OpenBraceToken);
      const end = f.match(b);
      const name = named ? f.text(i + 1) : 'default';
      out.push({
        name, kind: 'class', exported, line: f.line(f.toks[named ? i + 1 : i]!.start), sig: collapse(f.span(i, b)), doc: doc(),
        members: classMembers(f, b, end), fn: false, fp: f.fingerprint(b, end), start: f.toks[s]!.start, end: f.toks[end]!.end,
      });
      i = end + 1;
      continue;
    }
    if ((k === K.ConstKeyword || k === K.LetKeyword || k === K.VarKeyword) && f.kind(i + 1) === K.EnumKeyword) i++;
    if (k === K.ConstKeyword || k === K.LetKeyword || k === K.VarKeyword) {
      const end = f.statementEnd(i);
      const last = f.kind(end) === K.SemicolonToken ? end - 1 : end;
      if (f.kind(i + 1) === K.Identifier) {
        const nm = i + 1;
        const name = f.text(nm);
        const eq = f.find(nm, K.EqualsToken, last + 1);
        const v = eq + 1;
        const fsig = eq <= last ? fnSig(f, v, last) : undefined;
        const members: string[] = [];
        let sig: string;
        if (fsig !== undefined) sig = `${name}${fsig}`;
        else {
          const colon = f.kind(nm + 1) === K.ColonToken ? f.span(nm + 1, Math.min(eq, last + 1)) : '';
          if (f.kind(v) === K.OpenBraceToken && eq <= last) members.push(...objectMembers(f, name, exported, v, f.match(v), out));
          // a template literal (a shader text, a page) shows as `…`: its functions are listed apart
          const value = eq > last ? '' : TEMPLATE.has(f.kind(v)!) ? '`…`' : f.span(v, last + 1);
          sig = colon ? `${name}${colon}` : members.length ? `${name} = { ${members.join(', ')} }` : `${name} = ${value}`;
        }
        out.push({
          name, kind: 'const', exported, line: f.line(f.toks[nm]!.start), sig: collapse(sig, fsig === undefined && !members.length ? 90 : SIG_MAX),
          doc: doc(), members, fn: fsig !== undefined, fp: eq <= last ? f.fingerprint(v, last) : [], start: f.toks[s]!.start, end: f.toks[end]!.end,
        });
      }
      i = end + 1;
      continue;
    }
    if ((k === K.InterfaceKeyword || k === K.TypeKeyword || k === K.EnumKeyword) && f.kind(i + 1) === K.Identifier) {
      const end = k === K.TypeKeyword ? f.statementEnd(i) : f.match(f.find(i, K.OpenBraceToken));
      out.push({
        name: f.text(i + 1), kind: 'type', exported, line: f.line(f.toks[i + 1]!.start), sig: f.text(i + 1), doc: doc(), members: [],
        fn: false, fp: [], start: f.toks[s]!.start, end: f.toks[end]!.end,
      });
      i = end + 1;
      continue;
    }
    if (exported && k === K.OpenBraceToken) {
      const close = f.match(i);
      const end = f.statementEnd(close);
      for (const part of f.span(i + 1, close).split(',')) {
        const words = part.trim().split(/\s+/).filter((w) => w && w !== 'type');
        const name = words[words.length - 1];
        if (!name) continue;
        out.push({
          name, kind: 're-export', exported, line: f.line(f.toks[i]!.start), sig: collapse(f.span(s, end + 1)), members: [], fn: false, fp: [],
          start: f.toks[s]!.start, end: f.toks[end]!.end,
        });
      }
      i = end + 1;
      continue;
    }
    i = Math.max(f.statementEnd(i), s) + 1;
  }
  return out;
}

/** The first comment block of the file: the leading comments of the first token, or of the first one after the imports. */
function headerOf(f: SourceFile): string {
  let i = 0;
  for (;;) {
    const t = f.toks[i];
    if (!t) return '';
    const ranges = getLeadingCommentRanges(f.src, t.full) ?? [];
    if (ranges.length) {
      const lines: string[] = [];
      let at = f.line(ranges[0]!.pos);
      for (const r of ranges) {
        if (f.line(r.pos) > at + 1) break;
        lines.push(commentText(f.src.slice(r.pos, r.end)));
        at = f.line(r.end);
      }
      // a block that touches the token is the doc of the token, not the header of the file
      if (at < f.line(t.start) - 1 || f.kind(i) === K.ImportKeyword || i === 0) {
        const text = lines.filter((l) => !isBanner(l)).join(' ').replace(/\s+/g, ' ').trim();
        return text.length > HEADER_MAX ? `${text.slice(0, HEADER_MAX - 1)}…` : text;
      }
      return '';
    }
    if (f.kind(i) !== K.ImportKeyword) return '';
    i = f.statementEnd(i) + 1;
  }
}

/** GLSL type and qualifier words: they keep their text in a GLSL fingerprint. */
const GLSL_RET = /\b(void|float|int|uint|bool|[iub]?vec[234]|mat[234](?:x[234])?)\s+([A-Za-z_]\w*)\s*\(([^()]*)\)\s*\{/g;

/** GLSL text without comments, with the same length (comments become spaces, line breaks stay). */
function stripGlslComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '));
}

/** The GLSL functions in the template literals of the file. */
function scanGlsl(f: SourceFile, decls: Decl[]): GlslFn[] {
  const out: GlslFn[] = [];
  // join each template literal into one text; `${...}` becomes `0`. `map` keeps the source offset of each part.
  const stack: { text: string; map: [number, number][] }[] = [];
  const done: { text: string; map: [number, number][] }[] = [];
  for (const t of f.toks) {
    if (!TEMPLATE.has(t.kind)) continue;
    const part = templateText(f.src, t);
    if (t.kind === K.NoSubstitutionTemplateLiteral) done.push({ text: part, map: [[0, t.start + 1]] });
    else if (t.kind === K.TemplateHead) stack.push({ text: part, map: [[0, t.start + 1]] });
    else {
      const cur = stack[stack.length - 1];
      if (!cur) continue;
      cur.text += '0';
      cur.map.push([cur.text.length, t.start + 1]);
      cur.text += part;
      if (t.kind === K.TemplateTail) done.push(stack.pop()!);
    }
  }
  for (const tpl of done) {
    if (!/\b(?:void|float|vec[234])\b/.test(tpl.text)) continue;
    const text = stripGlslComments(tpl.text);
    const srcOf = (pos: number) => {
      let m = tpl.map[0]!;
      for (const e of tpl.map) if (e[0] <= pos) m = e;
      return m[1] + pos - m[0];
    };
    for (const m of text.matchAll(GLSL_RET)) {
      const name = m[2]!;
      if (name === 'main') continue;
      const open = m.index! + m[0].length - 1;
      let depth = 0, close = open;
      for (let c = open; c < text.length; c++) {
        if (text[c] === '{') depth++;
        else if (text[c] === '}' && --depth === 0) { close = c; break; }
      }
      const pos = srcOf(m.index! + m[0].indexOf(name));
      const sig = `${m[1]} ${name}(${m[3]!.replace(/\s+/g, ' ').trim()})`;
      const body = text.slice(m.index! + m[0].indexOf('('), close + 1);
      const owner = decls.find((d) => d.kind !== 're-export' && !d.name.includes('.') && d.start <= pos && pos < d.end)?.name;
      out.push({ name, line: f.line(pos), sig, fp: [m[1]!, ...(body.match(/[A-Za-z_]\w*|\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\S/g) ?? [])], owner });
    }
  }
  return out;
}

/** Header, declarations and GLSL functions of one source text. */
export function scanFile(src: string): FileScan {
  const f = new SourceFile(src.replaceAll('\r\n', '\n'));
  const decls = scanDecls(f);
  return { header: headerOf(f), decls, glsl: scanGlsl(f, decls) };
}
