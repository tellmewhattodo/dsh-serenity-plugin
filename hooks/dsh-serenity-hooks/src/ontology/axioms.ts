/**
 * axioms.ts — 公理表达式语言（AEL）的标记化、递归下降解析与 AST 引用收集；不依赖本体模型与文件系统。
 */

// ═══════════════════════════════════════════════════════════════════
// Axiom Expression Language (AEL) — Lexer + Parser
// ═══════════════════════════════════════════════════════════════════

export type TokenKind =
  | "ident" | "number" | "string" | "boolean" | "null" | "dot"
  | "lparen" | "rparen" | "comma" | "colon"
  | "gt" | "gte" | "lt" | "lte" | "eq" | "neq"
  | "and" | "or" | "not" | "implies"
  | "exists" | "forall" | "in"
  | "plus" | "minus"
  | "eof";

export interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

export interface ParseError {
  message: string;
  pos: number;
}

const KEYWORDS: Record<string, TokenKind> = {
  "and": "and", "or": "or", "not": "not", "implies": "implies",
  "exists": "exists", "forall": "forall", "in": "in",
  "true": "boolean", "false": "boolean", "null": "null",
};

export function tokenize(input: string): { tokens: Token[]; errors: ParseError[] } {
  const tokens: Token[] = [];
  const errors: ParseError[] = [];
  let i = 0;

  function advance(n: number): void { i += n; }
  function pos(): number { return i; }

  while (i < input.length) {
    const ch = input[i]!;

    // whitespace
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      advance(1);
      continue;
    }

    // single-quoted string
    if (ch === "'") {
      const start = pos();
      advance(1);
      let val = "";
      while (i < input.length && input[i] !== "'") {
        val += input[i];
        advance(1);
      }
      if (i >= input.length) {
        errors.push({ message: "Unterminated string literal", pos: start });
      } else {
        advance(1); // closing quote
      }
      tokens.push({ kind: "string", value: val, pos: start });
      continue;
    }

    // number
    if (/[0-9]/.test(ch)) {
      const start = pos();
      let num = "";
      while (i < input.length && /[0-9]/.test(input[i]!)) {
        num += input[i];
        advance(1);
      }
      if (i < input.length && input[i] === "." && i + 1 < input.length && /[0-9]/.test(input[i + 1]!)) {
        num += ".";
        advance(1);
        while (i < input.length && /[0-9]/.test(input[i]!)) {
          num += input[i];
          advance(1);
        }
      }
      tokens.push({ kind: "number", value: num, pos: start });
      continue;
    }

    // identifiers and keywords
    if (/[a-zA-Z_]/.test(ch)) {
      const start = pos();
      let ident = "";
      while (i < input.length && /[a-zA-Z0-9_]/.test(input[i]!)) {
        ident += input[i];
        advance(1);
      }
      const kw = KEYWORDS[ident];
      tokens.push({ kind: kw || "ident", value: ident, pos: start });
      continue;
    }

    // multi-character operators
    if (ch === ">" || ch === "<" || ch === "=" || ch === "!") {
      const start = pos();
      const op = input.slice(i, i + 2);
      if (op === ">=") { tokens.push({ kind: "gte", value: ">=", pos: start }); advance(2); }
      else if (op === "<=") { tokens.push({ kind: "lte", value: "<=", pos: start }); advance(2); }
      else if (op === "==") { tokens.push({ kind: "eq", value: "==", pos: start }); advance(2); }
      else if (op === "!=") { tokens.push({ kind: "neq", value: "!=", pos: start }); advance(2); }
      else if (ch === ">") { tokens.push({ kind: "gt", value: ">", pos: start }); advance(1); }
      else if (ch === "<") { tokens.push({ kind: "lt", value: "<", pos: start }); advance(1); }
      else {
        errors.push({ message: `Unexpected character: ${ch}`, pos: start });
        advance(1);
      }
      continue;
    }

    // single-character tokens
    switch (ch) {
      case "(": tokens.push({ kind: "lparen", value: "(", pos: pos() }); advance(1); break;
      case ")": tokens.push({ kind: "rparen", value: ")", pos: pos() }); advance(1); break;
      case ",": tokens.push({ kind: "comma", value: ",", pos: pos() }); advance(1); break;
      case ":": tokens.push({ kind: "colon", value: ":", pos: pos() }); advance(1); break;
      case ".": tokens.push({ kind: "dot", value: ".", pos: pos() }); advance(1); break;
      case "+": tokens.push({ kind: "plus", value: "+", pos: pos() }); advance(1); break;
      case "-": tokens.push({ kind: "minus", value: "-", pos: pos() }); advance(1); break;
      default:
        errors.push({ message: `Unexpected character: ${ch}`, pos: pos() });
        advance(1);
    }
  }

  tokens.push({ kind: "eof", value: "", pos: i });
  return { tokens, errors };
}

// AST types
export type ExprNode =
  | PropAccessNode
  | LiteralNode
  | FuncCallNode
  | QuantifierNode
  | BinaryOpNode
  | UnaryOpNode
  | ImplicationNode
  | ParensNode;

export interface PropAccessNode { kind: "propAccess"; path: string[]; pos: number }
export interface LiteralNode { kind: "literal"; value: string | number | boolean | null; raw: string; pos: number }
export interface FuncCallNode { kind: "funcCall"; name: string; args: ExprNode[]; pos: number }
export interface QuantifierNode { kind: "quantifier"; quant: "exists" | "forall"; variable: string; typeName: string; body: ExprNode; pos: number }
export interface BinaryOpNode { kind: "binaryOp"; op: string; left: ExprNode; right: ExprNode; pos: number }
export interface UnaryOpNode { kind: "unaryOp"; op: "not" | "minus"; operand: ExprNode; pos: number }
export interface ImplicationNode { kind: "implication"; antecedent: ExprNode; consequent: ExprNode; pos: number }
export interface ParensNode { kind: "parens"; expr: ExprNode; pos: number }

export interface ParseResult {
  ast: ExprNode | null;
  errors: ParseError[];
}

export class AxiomParser {
  private tokens: Token[];
  private idx: number;
  public errors: ParseError[];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
    this.idx = 0;
    this.errors = [];
  }

  private current(): Token { return this.tokens[this.idx]!; }
  private advance(): Token { return this.tokens[this.idx++]!; }

  private expect(kind: TokenKind, msg: string): Token | null {
    if (this.current().kind === kind) {
      return this.advance();
    }
    this.errors.push({ message: msg, pos: this.current().pos });
    return null;
  }

  parse(): ParseResult {
    const ast = this.parseExpr();
    return { ast: this.errors.length === 0 ? ast : null, errors: this.errors };
  }

  // expr ::= implication
  private parseExpr(): ExprNode {
    return this.parseImplication();
  }

  // implication ::= or_expr ('implies' or_expr)?
  private parseImplication(): ExprNode {
    const left = this.parseLogicalOr();
    if (this.current().kind === "implies") {
      const pos = this.current().pos;
      this.advance();
      const right = this.parseLogicalOr();
      return { kind: "implication", antecedent: left, consequent: right, pos };
    }
    return left;
  }

  // or_expr ::= and_expr ('or' and_expr)*
  private parseLogicalOr(): ExprNode {
    let left = this.parseLogicalAnd();
    while (this.current().kind === "or") {
      const pos = this.current().pos;
      this.advance();
      const right = this.parseLogicalAnd();
      left = { kind: "binaryOp", op: "or", left, right, pos };
    }
    return left;
  }

  // and_expr ::= not_expr ('and' not_expr)*
  private parseLogicalAnd(): ExprNode {
    let left = this.parseUnary();
    while (this.current().kind === "and") {
      const pos = this.current().pos;
      this.advance();
      const right = this.parseUnary();
      left = { kind: "binaryOp", op: "and", left, right, pos };
    }
    return left;
  }

  // unary ::= 'not' unary | comparison
  private parseUnary(): ExprNode {
    if (this.current().kind === "not") {
      const pos = this.current().pos;
      this.advance();
      const operand = this.parseUnary();
      return { kind: "unaryOp", op: "not", operand, pos };
    }
    return this.parseComparison();
  }

  // comparison ::= additive (cmp_op additive)?
  private parseComparison(): ExprNode {
    const left = this.parseAdditive();
    const cmpKinds: TokenKind[] = ["gt", "gte", "lt", "lte", "eq", "neq", "in"];
    if (cmpKinds.includes(this.current().kind)) {
      const pos = this.current().pos;
      let op = this.advance().value;
      // "not in" — check for "not in" sequence
      if (op === "in" && this.tokens[this.idx - 2]?.kind === "not") {
        op = "not in";
      }
      const right = this.parseAdditive();
      return { kind: "binaryOp", op, left, right, pos };
    }
    return left;
  }

  // additive ::= primary (('+' | '-') primary)*
  private parseAdditive(): ExprNode {
    let left = this.parsePrimary();
    while (this.current().kind === "plus" || this.current().kind === "minus") {
      const pos = this.current().pos;
      const op = this.advance().value;
      const right = this.parsePrimary();
      left = { kind: "binaryOp", op, left, right, pos };
    }
    return left;
  }

  // primary ::= prop_access | literal | function_call | '(' expr ')' | quantifier
  private parsePrimary(): ExprNode {
    const tok = this.current();

    // '(' expr ')'
    if (tok.kind === "lparen") {
      const pos = tok.pos;
      this.advance();
      const expr = this.parseExpr();
      this.expect("rparen", "Expected ')' after expression");
      return { kind: "parens", expr, pos };
    }

    // quantifier: exists/forall ident in ident : expr
    if (tok.kind === "exists" || tok.kind === "forall") {
      const pos = tok.pos;
      const quant = tok.kind as "exists" | "forall";
      this.advance();
      const varTok = this.expect("ident", "Expected variable after " + quant);
      if (!varTok) return { kind: "literal", value: null, raw: "null", pos };
      this.expect("in", "Expected 'in' after variable");
      const typeTok = this.expect("ident", "Expected type after 'in'");
      if (!typeTok) return { kind: "literal", value: null, raw: "null", pos };
      this.expect("colon", "Expected ':' after type in quantifier");
      const body = this.parseExpr();
      return { kind: "quantifier", quant, variable: varTok.value, typeName: typeTok.value, body, pos };
    }

    // function_call: IDENT '(' arg_list? ')'
    if (tok.kind === "ident" && this.tokens[this.idx + 1]?.kind === "lparen") {
      const pos = tok.pos;
      const name = this.advance().value;
      this.advance(); // '('
      const args: ExprNode[] = [];
      if (this.current().kind !== "rparen") {
        args.push(this.parseExpr());
        while (this.current().kind === "comma") {
          this.advance();
          args.push(this.parseExpr());
        }
      }
      this.expect("rparen", `Expected ')' after args of ${name}`);
      return { kind: "funcCall", name, args, pos };
    }

    // prop_access: IDENT ('.' IDENT)*
    if (tok.kind === "ident") {
      const pos = tok.pos;
      const path: string[] = [this.advance().value];
      while (this.current().kind === "dot") {
        this.advance(); // consume '.'
        const next = this.expect("ident", "Expected identifier after '.'");
        if (next) path.push(next.value);
      }
      return { kind: "propAccess", path, pos };
    }

    // literal: number | string | boolean | null
    if (tok.kind === "number") {
      const pos = tok.pos;
      const raw = tok.value;
      this.advance();
      return { kind: "literal", value: raw.includes(".") ? parseFloat(raw) : parseInt(raw, 10), raw, pos };
    }
    if (tok.kind === "string") {
      const pos = tok.pos;
      const val = tok.value;
      this.advance();
      return { kind: "literal", value: val, raw: "'" + val + "'", pos };
    }
    if (tok.kind === "boolean") {
      const pos = tok.pos;
      const val = tok.value === "true";
      this.advance();
      return { kind: "literal", value: val, raw: tok.value, pos };
    }
    if (tok.kind === "null") {
      const pos = tok.pos;
      this.advance();
      return { kind: "literal", value: null, raw: "null", pos };
    }

    this.errors.push({ message: `Unexpected token: ${tok.value}`, pos: tok.pos });
    return { kind: "literal", value: null, raw: "null", pos: tok.pos };
  }
}

interface AxiomValidationResult {
  valid: boolean;
  ast: ExprNode | null;
  errors: ParseError[];
  resolvedRefs: ResolvedRef[];
}

export interface ResolvedRef {
  kind: "type" | "relation" | "property" | "unknown";
  name: string;
  path: string[];
  pos: number;
}

export function collectRefs(node: ExprNode | null, boundVars: Set<string> = new Set()): ResolvedRef[] {
  if (!node) return [];
  const refs: ResolvedRef[] = [];
  function walk(n: ExprNode, bv: Set<string>): void {
    switch (n.kind) {
      case "propAccess": {
        if (n.path.length >= 1) {
          const first = n.path[0]!;
          // Skip if first segment is a bound variable (e.g. 'e' in 'e.h_op')
          if (bv.has(first)) break;
          refs.push({ kind: "property", name: n.path.join("."), path: n.path, pos: n.pos });
        }
        break;
      }
      case "funcCall":
        if (!bv.has(n.name)) {
          refs.push({ kind: "unknown", name: n.name, path: [n.name], pos: n.pos });
        }
        n.args.forEach((a) => walk(a, bv));
        break;
      case "quantifier": {
        refs.push({ kind: "type", name: n.typeName, path: [n.typeName], pos: n.pos });
        const inner = new Set(bv);
        inner.add(n.variable);
        walk(n.body, inner);
        break;
      }
      case "binaryOp":
        walk(n.left, bv);
        walk(n.right, bv);
        break;
      case "unaryOp":
        walk(n.operand, bv);
        break;
      case "implication":
        walk(n.antecedent, bv);
        walk(n.consequent, bv);
        break;
      case "parens":
        walk(n.expr, bv);
        break;
      case "literal":
        break;
    }
  }
  walk(node, boundVars);
  return refs;
}
