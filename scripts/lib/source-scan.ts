/**
 * A small TypeScript source scanner.
 *
 * Two repository checks need to know two different things about a file: what
 * the *code* says (an identifier, a call, an operator) and what the *string
 * literals* say (a setting name, an upstream path). A regular expression over
 * the raw file cannot tell `"api/v1/me"` inside a comment from the same text in
 * code, and a full parser is more machinery than these checks justify.
 *
 * `scanSource` therefore blanks out comments and literal contents while
 * keeping every byte offset, so the caller can match structure on `code` and
 * read the literal values from the token list. Offsets are preserved so a
 * finding can be reported with a line number.
 *
 * The scanner is deliberately not a parser: it recognises comments, strings,
 * template literals and regular-expression literals well enough to find them,
 * and treats everything else as code.
 */

/** One piece of a string literal: plain text, or a `${…}` hole. */
export type LiteralPart =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "hole"; readonly value: string };

/** A quote character a string literal may start with. */
export type Quote = "'" | '"' | "`";

export type StringToken = {
  /** Offset of the opening quote. */
  readonly start: number;
  /** Offset just past the closing quote. */
  readonly end: number;
  readonly quote: Quote;
  readonly parts: readonly LiteralPart[];
  /** The literal's text with every hole replaced by an empty string. */
  readonly text: string;
};

export type SourceScan = {
  /**
   * The source with comments and literal contents replaced by spaces.
   *
   * Newlines survive, so a line number computed from an offset in `code` is
   * the line number in the original file. Template holes keep their code: a
   * hole is code, and blanking it would hide the expressions a caller may want
   * to see.
   */
  readonly code: string;
  readonly strings: readonly StringToken[];
  /** Literal tokens by their opening offset. */
  readonly byStart: ReadonlyMap<number, StringToken>;
};

const QUOTES = new Set<Quote>(["'", '"', "`"]);

/** The quote characters a string literal may start with. */
function isQuote(character: string): character is Quote {
  return QUOTES.has(character as Quote);
}

/** Characters after which a `/` opens a regular expression rather than divides. */
const REGEX_PRECEDERS = new Set([
  "(",
  ",",
  "=",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  ";",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "~",
  "^",
  "\n",
  "",
]);

function isIdentifierCharacter(character: string): boolean {
  return /[A-Za-z0-9_$]/.test(character);
}

function blank(value: string): string {
  return value.replace(/[^\n]/g, " ");
}

/**
 * Read a single- or double-quoted literal, honouring backslash escapes.
 *
 * Returns the literal's text and the offset just past the closing quote.
 */
function readQuoted(
  source: string,
  start: number,
): { text: string; end: number } | null {
  const quote = source[start]!;
  let index = start + 1;
  let text = "";
  while (index < source.length) {
    const character = source[index]!;
    if (character === "\\") {
      const next = source[index + 1];
      if (next === undefined) return null;
      text += next === "n" ? "\n" : next === "t" ? "\t" : next;
      index += 2;
      continue;
    }
    if (character === quote) return { text, end: index + 1 };
    if (character === "\n") return null;
    text += character;
    index += 1;
  }
  return null;
}

/**
 * Read a template literal, splitting it into text and `${…}` holes.
 */
function readTemplate(
  source: string,
  start: number,
): { parts: LiteralPart[]; end: number } | null {
  const parts: LiteralPart[] = [];
  let text = "";
  let index = start + 1;
  while (index < source.length) {
    const character = source[index]!;
    if (character === "\\") {
      const next = source[index + 1];
      if (next === undefined) return null;
      text += next;
      index += 2;
      continue;
    }
    if (character === "`") {
      if (text.length > 0) parts.push({ kind: "text", value: text });
      return { parts, end: index + 1 };
    }
    if (character === "$" && source[index + 1] === "{") {
      if (text.length > 0) {
        parts.push({ kind: "text", value: text });
        text = "";
      }
      let depth = 1;
      const holeStart = index + 2;
      index += 2;
      while (index < source.length && depth > 0) {
        const inner = source[index]!;
        if (inner === "{") depth += 1;
        else if (inner === "}") depth -= 1;
        if (depth === 0) break;
        index += 1;
      }
      if (depth !== 0) return null;
      parts.push({ kind: "hole", value: source.slice(holeStart, index) });
      index += 1;
      continue;
    }
    text += character;
    index += 1;
  }
  return null;
}

/**
 * Read a regular-expression literal.
 *
 * Only the extent matters — the checks never read a pattern's meaning — but
 * the extent has to be right, because a pattern may contain a quote
 * character (`/^"[A-Za-z0-9_-]{43}"$/`) and mistaking it for a string would
 * desynchronise everything after it.
 */
function readRegex(source: string, start: number): number | null {
  let index = start + 1;
  let inClass = false;
  while (index < source.length) {
    const character = source[index]!;
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "\n") return null;
    if (character === "[") inClass = true;
    else if (character === "]") inClass = false;
    else if (character === "/" && !inClass) {
      index += 1;
      while (index < source.length && /[a-z]/.test(source[index]!)) index += 1;
      return index;
    }
    index += 1;
  }
  return null;
}

/**
 * Scan a TypeScript source file.
 *
 * The result is a masked copy of the source plus the literal tokens. Nothing
 * here throws on malformed input: a file that does not parse is still scanned
 * as far as it can be, and the checks that use it report what they found.
 */
export function scanSource(source: string): SourceScan {
  const masked = [...source];
  const strings: StringToken[] = [];
  let index = 0;
  let previousSignificant = "";

  const blankRange = (from: number, to: number): void => {
    for (
      let position = from;
      position < to && position < masked.length;
      position += 1
    ) {
      if (masked[position] !== "\n") masked[position] = " ";
    }
  };

  while (index < source.length) {
    const character = source[index]!;

    if (character === "/" && source[index + 1] === "/") {
      let end = source.indexOf("\n", index);
      if (end === -1) end = source.length;
      blankRange(index, end);
      index = end;
      continue;
    }

    if (character === "/" && source[index + 1] === "*") {
      const close = source.indexOf("*/", index + 2);
      const end = close === -1 ? source.length : close + 2;
      blankRange(index, end);
      index = end;
      continue;
    }

    if (isQuote(character)) {
      if (character === "`") {
        const template = readTemplate(source, index);
        if (template === null) {
          index += 1;
          continue;
        }
        const token: StringToken = {
          start: index,
          end: template.end,
          quote: character,
          parts: template.parts,
          text: template.parts
            .map((part) => (part.kind === "text" ? part.value : ""))
            .join(""),
        };
        strings.push(token);
        let cursor = index + 1;
        for (const part of template.parts) {
          if (part.kind === "text") {
            blankRange(cursor, cursor + part.value.length);
            cursor += part.value.length;
            continue;
          }
          // A hole keeps its code: it is code, not literal text.
          cursor += part.value.length + 3;
        }
        blankRange(template.end - 1, template.end);
        index = template.end;
        previousSignificant = "`";
        continue;
      }
      const quoted = readQuoted(source, index);
      if (quoted === null) {
        index += 1;
        continue;
      }
      strings.push({
        start: index,
        end: quoted.end,
        quote: character,
        parts: [{ kind: "text", value: quoted.text }],
        text: quoted.text,
      });
      blankRange(index + 1, quoted.end - 1);
      index = quoted.end;
      previousSignificant = character;
      continue;
    }

    if (character === "/" && REGEX_PRECEDERS.has(previousSignificant)) {
      const end = readRegex(source, index);
      if (end !== null) {
        blankRange(index, end);
        index = end;
        previousSignificant = "/";
        continue;
      }
    }

    if (!/\s/.test(character)) {
      previousSignificant = isIdentifierCharacter(character) ? "x" : character;
    }
    index += 1;
  }

  const byStart = new Map<number, StringToken>();
  for (const token of strings) byStart.set(token.start, token);
  return { code: masked.join(""), strings, byStart };
}

/** The 1-based line number of an offset. */
export function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === "\n") line += 1;
  }
  return line;
}
