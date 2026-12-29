/**
 * turtle.ts — Turtle（W3C RDF 文本格式）的词法、解析与映射：文本 ↔ OntologyDefinition，另一方向是 Turtle 发出器。
 */

import { SR } from "./state.js";
import type { OntologyDefinition, TypeDef, RelationDef, AxiomDef, InstanceDef, PropertyDef } from "./types.js";

// ═══════════════════════════════════════════════════════════════════
// Turtle (Terse RDF Triple Language) — Lexer + Parser + Mapper
// Standard W3C format; pre-trained in all major LLMs
// ═══════════════════════════════════════════════════════════════════

const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
const OWL = "http://www.w3.org/2002/07/owl#";
const XSD = "http://www.w3.org/2001/XMLSchema#";

const STD_PREFIXES: Record<string, string> = {
  rdf: RDF, rdfs: RDFS, owl: OWL, xsd: XSD, sr: SR,
};

// ---- Turtle Tokenizer ----
export type TkKind = "qname" | "iri" | "a" | "literal" | "number" | "boolean" | "prefix" | "base"
  | "dot" | "semi" | "comma" | "lbracket" | "rbracket" | "lparen" | "rparen" | "eof";

export interface Tk { kind: TkKind; value: string; pos: number; datatype?: string; lang?: string; }

export function tokenizeTurtle(input: string): { tokens: Tk[]; errors: string[] } {
  const tokens: Tk[] = [];
  const errors: string[] = [];
  let i = 0;
  let safety = 0;
  function peek(n: number = 0): string { return i + n < input.length ? input[i + n]! : ""; }

  while (i < input.length) {
    if (++safety > 500000) { errors.push(`Tokenizer safety limit exceeded at position ${i}`); break; }
    const ch = input[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") { i++; continue; }
    if (ch === "#") { while (i < input.length && input[i] !== "\n") i++; continue; }

    if (ch === "@") {
      const start = i;
      i++; // skip '@'
      let kw = "";
      while (i < input.length && /[a-z]/i.test(input[i]!)) { kw += input[i]; i++; }
      if (kw === "prefix" || kw === "base") {
        tokens.push({ kind: kw, value: kw, pos: start });
      } else {
        errors.push(`Unknown directive @${kw} at ${start}`);
      }
      continue;
    }

    if (ch === "<") {
      const start = i;
      let iri = ""; i++;
      while (i < input.length && input[i] !== ">") { iri += input[i]; i++; }
      if (i < input.length) i++; else errors.push(`Unclosed IRI at ${start}`);
      tokens.push({ kind: "iri", value: iri, pos: start });
      continue;
    }

    if (ch === '"' || ch === "'") {
      const start = i, quote = ch;
      let val = ""; i++;
      // Triple-quoted string
      if (input[i] === quote && input[i + 1] === quote) {
        i += 2;
        while (i < input.length && !(input[i] === quote && input[i + 1] === quote && input[i + 2] === quote)) {
          val += input[i]; i++;
        }
        if (i < input.length) i += 3; else errors.push(`Unclosed triple-quoted string at ${start}`);
      } else {
        while (i < input.length && input[i] !== quote) {
          if (input[i] === "\\" && i + 1 < input.length) { val += input[++i]; }
          else { val += input[i]; }
          i++;
        }
        if (i < input.length) i++; else errors.push(`Unclosed string at ${start}`);
      }
      const tk: Tk = { kind: "literal", value: val, pos: start };
      // Optional datatype or language
      if (input[i] === "@" && /[a-z]/i.test(input[i + 1]!)) {
        i++; let lang = "";
        while (i < input.length && /[a-z-]/i.test(input[i]!)) { lang += input[i]; i++; }
        tk.lang = lang;
      } else if (input.slice(i, i + 2) === "^^") {
        i += 2;
        if (input[i] === "<") {
          i++; let dt = "";
          while (i < input.length && input[i] !== ">") { dt += input[i]; i++; }
          if (i < input.length) i++;
          tk.datatype = dt;
        }
      }
      tokens.push(tk);
      continue;
    }

    // Numbers (including negative, floats, exponents)
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(peek(1)))) {
      const start = i;
      let num = "";
      if (ch === "-") { num += ch; i++; }
      if (input[i] === ".") { num += "."; i++; }
      while (i < input.length && /[0-9]/.test(input[i]!)) { num += input[i]; i++; }
      if (input[i] === "." && !/[a-zA-Z]/.test(peek(1))) { num += "."; i++; while (i < input.length && /[0-9]/.test(input[i]!)) { num += input[i]; i++; } }
      if (input[i] === "e" || input[i] === "E") { num += input[i]; i++; if (input[i] === "-" || input[i] === "+") { num += input[i]; i++; } while (i < input.length && /[0-9]/.test(input[i]!)) { num += input[i]; i++; } }
      tokens.push({ kind: "number", value: num, pos: start });
      continue;
    }

    // QNames / identifiers / booleans / 'a'
    if (/[a-zA-Z_:]/.test(ch)) {
      const start = i;
      let ident = "";
      while (i < input.length && /[a-zA-Z0-9_-]/.test(input[i]!)) { ident += input[i]; i++; }
      if (i < input.length && input[i] === ":") {
        ident += ":"; i++;
        while (i < input.length && /[a-zA-Z0-9_-]/.test(input[i]!)) { ident += input[i]; i++; }
        tokens.push({ kind: ident === "a" ? "a" : "qname", value: ident, pos: start });
      } else {
        if (ident === "a") { tokens.push({ kind: "a", value: "a", pos: start }); }
        else if (ident === "true" || ident === "false") { tokens.push({ kind: "boolean", value: ident, pos: start }); }
            else { tokens.push({ kind: "qname", value: ident.startsWith(":") ? ident : (":" + ident), pos: start }); }
      }
      continue;
    }

    switch (ch) {
      case ".": tokens.push({ kind: "dot", value: ".", pos: i }); i++; break;
      case ";": tokens.push({ kind: "semi", value: ";", pos: i }); i++; break;
      case ",": tokens.push({ kind: "comma", value: ",", pos: i }); i++; break;
      case "[": tokens.push({ kind: "lbracket", value: "[", pos: i }); i++; break;
      case "]": tokens.push({ kind: "rbracket", value: "]", pos: i }); i++; break;
      case "(": tokens.push({ kind: "lparen", value: "(", pos: i }); i++; break;
      case ")": tokens.push({ kind: "rparen", value: ")", pos: i }); i++; break;
      default: errors.push(`Unexpected character '${ch}' at position ${i}`); i++;
    }
  }
  tokens.push({ kind: "eof", value: "", pos: i });
  return { tokens, errors };
}

// ---- Turtle → Triples Parser ----
export interface Triple { subject: string; predicate: string; object: string | number | boolean; objectType: "iri" | "literal" | "blank"; objectDatatype?: string; }

export interface TurtleParseResult { prefixes: Map<string, string>; triples: Triple[]; errors: string[]; }

export function parseTurtle(raw: string): TurtleParseResult {
  const { tokens, errors } = tokenizeTurtle(raw);
  if (errors.length > 0) return { prefixes: new Map(), triples: [], errors };

  const prefixes = new Map<string, string>();
  const p2q = new Map<string, string>(); // IRI → qname
  let baseIri = "http://example.org/onto#";
  let pos = 0; let blankCounter = 0;

  function nextBnode(): string { return `_:b${blankCounter++}`; }

  function peek(): Tk { return tokens[pos]!; }
  function advance(): Tk { return tokens[pos++]!; }
  function resolveIri(tk: Tk): string {
    if (tk.kind === "iri") return tk.value;
    if (tk.kind === "a") return RDF + "type";
    if (tk.kind === "qname") {
      const colon = tk.value.indexOf(":");
      const prefix = tk.value.slice(0, colon);
      const local = tk.value.slice(colon + 1);
      // 🔴 **A45 修复（v1.56.1）**：空前缀（`:Local`）**必须先看文件自己声明的默认前缀**
      //    （`@prefix : <…>`），只有它没声明时才回落到 `baseIri`。
      //    修前这里直接 `return baseIri + local` ⇒ 文件写的 `@prefix :` **形同虚设**：
      //    所有 `:Local` 都被解析成 `http://example.org/onto#Local`（硬编码值）。
      //    症状（2026-10-12 探针实测，见 `tests/ontology-engine.test.ts` 的 A45 组）：
      //    `i2q()` 回不到任何前缀 ⇒ 类型名变成 `<完整 IRI>` ⇒ M9 的**裸名查表**失败
      //    ⇒ 对「默认前缀不是那个硬编码值」的文件报**假错**
      //    （`ERR [M9] quantifier references unknown type "X"`）。
      //    ⚠️ 语义顺序：真 Turtle 里 `:X` 由 `:` 前缀展开、`@base` 只管相对 IRI
      //    ⇒ **`@prefix :` 优先于 `@base` 是对的**。
      if (prefix === "") {
        const def = prefixes.get("");
        return def !== undefined ? def + local : baseIri + local;
      }
      const ns = prefixes.get(prefix);
      return ns ? ns + local : `unknown:${tk.value}`;
    }
    return tk.value;
  }

  function parseObject(): { value: string | number | boolean; type: "iri" | "literal" | "blank"; datatype?: string } | null {
    const tk = peek();
    if (tk.kind === "iri") { advance(); return { value: tk.value, type: "iri" }; }
    if (tk.kind === "qname" || tk.kind === "a") { advance(); return { value: resolveIri(tk), type: "iri" }; }
    if (tk.kind === "literal") { advance(); return { value: tk.value, type: "literal", datatype: tk.datatype }; }
    if (tk.kind === "number") { advance(); return { value: tk.value.includes(".") ? parseFloat(tk.value) : parseInt(tk.value, 10), type: "literal", datatype: tk.value.includes(".") ? XSD + "double" : XSD + "integer" }; }
    if (tk.kind === "boolean") { advance(); return { value: tk.value === "true", type: "literal", datatype: XSD + "boolean" }; }
    if (tk.kind === "lbracket") {
      const bnode = nextBnode();
      advance(); // skip [
      while (peek().kind !== "rbracket" && peek().kind !== "eof") {
        const pred = peek();
        if (pred.kind !== "qname" && pred.kind !== "a") { errors.push(`Expected predicate in blank node at ${pred.pos}`); break; }
        advance();
        const obj = parseObject();
        if (!obj) { errors.push(`Expected object in blank node at ${peek().pos}`); break; }
        const objVal = obj.type === "iri" ? obj.value as string : `"${obj.value}"`;
        triples.push({ subject: bnode, predicate: resolveIri(pred), object: obj.value, objectType: obj.type, objectDatatype: obj.datatype });
        if (peek().kind === "semi") advance();
        else if (peek().kind === "dot") { advance(); break; }
        else break;
      }
      if (peek().kind === "dot") advance();
      if (peek().kind === "rbracket") advance();
      else errors.push(`Expected ] at position ${peek().pos}`);
      return { value: bnode, type: "blank" };
    }
    if (tk.kind === "lparen") {
      advance();
      const values: { value: string | number | boolean; type: "iri" | "literal" | "blank"; datatype?: string }[] = [];
      while (peek().kind !== "rparen" && peek().kind !== "eof") {
        // Skip commas between collection items
        if (peek().kind === "comma") { advance(); continue; }
        const obj = parseObject();
        if (obj) values.push(obj);
        else break; // stop on unexpected token
      }
      if (peek().kind === "rparen") advance();
      const lit = values.map(v => v.type === "iri" ? `<${v.value}>` : `"${v.value}"`).join(" ");
      return { value: lit, type: "literal" };
    }
    return null;
  }

  const triples: Triple[] = [];
  let safetyLoop = 0;

  while (peek().kind !== "eof") {
    if (++safetyLoop > 100000) { errors.push("Parser safety limit exceeded"); break; }
    const tk = peek();

    // @prefix name: <IRI> .
    if (tk.kind === "prefix") {
      advance();
      const nameTk = peek();
      if (nameTk.kind !== "qname") { errors.push(`Expected prefix name after @prefix at ${nameTk.pos}`); break; }
      const nameStr = nameTk.value.replace(/:$/, "");
      advance();
      const iriTk = peek();
      if (iriTk.kind !== "iri") { errors.push(`Expected IRI after prefix name at ${iriTk.pos}`); break; }
      advance();
      prefixes.set(nameStr, iriTk.value);
      p2q.set(iriTk.value, nameStr);
      if (peek().kind === "dot") advance();
      continue;
    }

    // @base <IRI> .
    if (tk.kind === "base") {
      advance();
      const iriTk = peek();
      if (iriTk.kind !== "iri") { errors.push(`Expected IRI after @base at ${iriTk.pos}`); break; }
      baseIri = iriTk.value;
      advance();
      if (peek().kind === "dot") advance();
      continue;
    }

    // Subject predicate object [ . | ; | , ]
    let subject = "";
    if (tk.kind === "lbracket") {
      subject = nextBnode();
      advance();
      const subjPred = peek();
      if (subjPred.kind !== "qname" && subjPred.kind !== "a") { errors.push(`Expected predicate in blank node subject at ${subjPred.pos}`); break; }
      advance();
      const subjObj = parseObject();
      if (!subjObj) { errors.push(`Expected object in blank node at ${peek().pos}`); break; }
      triples.push({ subject, predicate: resolveIri(subjPred), object: subjObj.value, objectType: subjObj.type, objectDatatype: subjObj.datatype });
      if (peek().kind === "rbracket") advance();
      else { errors.push(`Expected ] at ${peek().pos}`); break; }
    } else if (tk.kind === "qname" || tk.kind === "iri") {
      subject = resolveIri(tk);
      advance();
    } else {
      errors.push(`Expected subject at position ${tk.pos}, got ${tk.kind}`);
      break;
    }

    // Predicate-object pairs separated by ; or terminated by .
    let subjDone = false;
    let currentPred = "";
    while (!subjDone && peek().kind !== "eof") {
      const pk = peek();
      if (pk.kind === "dot") { advance(); subjDone = true; continue; }
      if (pk.kind === "semi") { advance(); currentPred = ""; continue; }
      if (pk.kind === "comma") {
        advance();
        if (!currentPred) { errors.push(`Comma without preceding predicate at ${pk.pos}`); break; }
        const obj = parseObject();
        if (!obj) { errors.push(`Expected object after comma at ${peek().pos}`); break; }
        triples.push({ subject, predicate: currentPred, object: obj.value, objectType: obj.type, objectDatatype: obj.datatype });
        continue;
      }
      // predicate
      if (pk.kind === "qname" || pk.kind === "a") {
        currentPred = resolveIri(pk);
        advance();
        const obj = parseObject();
        if (!obj) { errors.push(`Expected object after predicate at ${peek().pos}`); break; }
        triples.push({ subject, predicate: currentPred, object: obj.value, objectType: obj.type, objectDatatype: obj.datatype });
        continue;
      }
      if (pk.kind === "rbracket") break;
      errors.push(`Unexpected token ${pk.kind} at ${pk.pos}`);
      break;
    }
  }

  return { prefixes, triples, errors };
}

// ---- Turtle RDF triples → OntologyDefinition ----
function bnodeId(node: string): string {
  return node.startsWith("_:b") ? node : "";
}

function i2q(iri: string, prefixes: Map<string, string>): string {
  // Find the best prefix match
  let best: string | null = null;
  let bestLen = 0;
  for (const [p, ns] of prefixes) {
    if (iri.startsWith(ns) && ns.length > bestLen) {
      best = p;
      bestLen = ns.length;
    }
  }
  if (best !== null) return best + ":" + iri.slice(bestLen);
  // Try standard prefixes
  for (const [p, ns] of Object.entries(STD_PREFIXES)) {
    if (iri.startsWith(ns)) return p + ":" + iri.slice(ns.length);
  }
  return "<" + iri + ">";
}

function stripDefaultPrefix(name: string): string {
  if (name.startsWith(":")) return name.slice(1);
  return name;
}

export function turtleToOnto(r: TurtleParseResult): OntologyDefinition {
  const { prefixes, triples, errors } = r;
  const onto: OntologyDefinition = { types: {}, relations: {}, axioms: [], instances: [] };

  // Group triples by subject
  const subjectMap = new Map<string, Triple[]>();
  for (const t of triples) {
    const list = subjectMap.get(t.subject) || [];
    list.push(t);
    subjectMap.set(t.subject, list);
  }

  // Collect type candidates, property candidates, and bnode mappings first
  const typeIris = new Set<string>();
  const propIris = new Set<string>();
  const ontologyIris = new Set<string>();
  for (const [subj, stmts] of subjectMap) {
    for (const s of stmts) {
      if (s.predicate === RDF + "type") {
        const obj = typeof s.object === "string" ? s.object : "";
        if (obj === OWL + "Class" || obj === RDFS + "Class") typeIris.add(subj);
        else if (obj === OWL + "ObjectProperty" || obj === OWL + "DatatypeProperty" || obj === RDF + "Property") propIris.add(subj);
        else if (obj === OWL + "Ontology") ontologyIris.add(subj);
        else if (obj === OWL + "FunctionalProperty") {
          // marker on existing property
          const pname = stripDefaultPrefix(i2q(subj, prefixes));
          if (!onto.relations![pname]) onto.relations![pname] = {};
          onto.relations![pname].functional = true;
        } else if (obj === OWL + "TransitiveProperty") {
          const pname = stripDefaultPrefix(i2q(subj, prefixes));
          if (!onto.relations![pname]) onto.relations![pname] = {};
          onto.relations![pname].transitive = true;
        } else if (obj === OWL + "SymmetricProperty") {
          const pname = stripDefaultPrefix(i2q(subj, prefixes));
          if (!onto.relations![pname]) onto.relations![pname] = {};
          onto.relations![pname].symmetric = true;
        }
      }
    }
  }

  // Parse ontology-level metadata
  for (const [subj, stmts] of subjectMap) {
    if (ontologyIris.has(subj)) {
      for (const s of stmts) {
        if (s.predicate === SR + "name" || s.predicate === RDFS + "label") onto.name = String(s.object);
        if (s.predicate === OWL + "versionInfo") onto.version = String(s.object);
        if (s.predicate === OWL + "imports") {
          if (!onto.imports) onto.imports = [];
          onto.imports.push(String(s.object));
        }
      }
    }
  }

  // Parse types
  for (const [iri, stmts] of subjectMap) {
    if (!typeIris.has(iri)) continue;
    const name = stripDefaultPrefix(i2q(iri, prefixes));
    const td: TypeDef = {};
    for (const s of stmts) {
      if (s.predicate === RDFS + "subClassOf") td.superTypes = [...(td.superTypes || []), stripDefaultPrefix(i2q(String(s.object), prefixes))];
      if (s.predicate === RDFS + "label") { td.label = String(s.object); td.description = String(s.object); }
      else if (s.predicate === RDFS + "comment") { td.comment = String(s.object); if (td.label === undefined) td.description = String(s.object); }
      if (s.predicate === SR + "rigidity") td.rigidity = String(s.object) as TypeDef["rigidity"];
      if (s.predicate === SR + "identity") {
        td.identity = [...(td.identity || []), String(s.object)];
      }
      if (s.predicate === SR + "dependsOn") {
        td.dependsOn = [...(td.dependsOn || []), stripDefaultPrefix(i2q(String(s.object), prefixes))];
      }
    }
    // Parse nested property blank nodes for this type
    for (const s of stmts) {
      if (s.predicate === SR + "property" && s.objectType === "blank") {
        const pnode = String(s.object);
        const pstmts = subjectMap.get(pnode) || [];
        const pdef: PropertyDef = { type: "string" };
        for (const ps of pstmts) {
          if (ps.predicate === SR + "name") { /* stored as key */ }
          if (ps.predicate === SR + "propType" || ps.predicate === RDF + "type") pdef.type = String(ps.object);
          if (ps.predicate === SR + "cardinality") pdef.cardinality = String(ps.object);
          if (ps.predicate === SR + "values") {
            if (ps.objectType === "literal") {
              pdef.values = String(ps.object).split(/\s+/).filter(Boolean);
            }
          }
        }
        const propName = pstmts.find(ps => ps.predicate === SR + "name");
        if (propName && typeof propName.object === "string") {
          if (!td.properties) td.properties = {};
          td.properties[propName.object] = pdef;
        }
      }
    }
    onto.types![name] = td;
  }

  // Parse relations
  for (const [iri, stmts] of subjectMap) {
    if (!propIris.has(iri)) continue;
    const name = stripDefaultPrefix(i2q(iri, prefixes));
    const rd: RelationDef = {};
    for (const s of stmts) {
      if (s.predicate === RDFS + "domain") rd.domain = stripDefaultPrefix(i2q(String(s.object), prefixes));
      if (s.predicate === RDFS + "range") rd.range = stripDefaultPrefix(i2q(String(s.object), prefixes));
      if (s.predicate === RDFS + "label") rd.label = String(s.object);
      if (s.predicate === RDFS + "comment") rd.comment = String(s.object);
      if (s.predicate === SR + "cardinality") rd.cardinality = String(s.object);
      // Functional/Transitive/Symmetric already handled above
    }
    onto.relations![name] = rd;
  }

  // Parse axioms — **两种主语写法都要收**（2026-10-13 S142 第一次修正）
  // 🔴 原实现**只认匿名式**（`:onto sr:axiom [ … ]`，靠 `s.objectType === "blank"`）⇒
  //    **具名式**（`:ax-rule-has-a-source a sr:Axiom ; sr:axiomRule "…"`）**一条都收不到**。
  //    而这是**同一个病的镜像**：viz 只认具名式（⇒ 8/16 文件公理数归零），
  //    引擎只认匿名式（⇒ `home-rhetoric` 的 9 条具名公理在引擎侧消失，只剩继承来的）。
  //    实测：`home-rhetoric/skill.ttl` 的 9 条 `a sr:Axiom` 在 `explain` 上从不出现。
  //    ⇒ 判据 = **`a sr:Axiom` 这件事本身**（与主语写法无关），另加原本兼容的 `sr:axiom` 谓词形态。
  const axiomBnodes = new Set<string>();
  for (const [, stmts] of subjectMap) {
    for (const s of stmts) {
      if (s.predicate === SR + "axiom" && s.objectType === "blank") axiomBnodes.add(String(s.object));
    }
  }
  for (const [subj, stmts] of subjectMap) {
    // ① 匿名式：只收 `sr:axiom` 指过去的那个空白节点（不是所有空白节点）
    // ② 具名式：主语自己 `a sr:Axiom`
    const isNamed = stmts.some(
      (s) => s.predicate === RDF + "type" && stripDefaultPrefix(i2q(String(s.object), prefixes)) === "sr:Axiom",
    );
    if (!axiomBnodes.has(subj) && !isNamed) continue;
    const astmts = stmts;
    const ad: AxiomDef = { rule: "" };
    for (const as_ of astmts) {
      if (as_.predicate === SR + "description") ad.description = String(as_.object);
      else if (as_.predicate === RDFS + "label") { ad.label = String(as_.object); if (ad.description === undefined) ad.description = String(as_.object); }
      else if (as_.predicate === RDFS + "comment") { ad.comment = String(as_.object); if (ad.description === undefined) ad.description = String(as_.object); }
      if (as_.predicate === SR + "axiomRule" || as_.predicate === SR + "rule") ad.rule = String(as_.object);
      if (as_.predicate === SR + "axiomType") ad.type = String(as_.object);
    }
    onto.axioms!.push(ad);
  }

  // Parse instances — `:Name a :SomeDeclaredClass ; <字面量谓语> "…"`（2026-10-13 S142）
  // 🔴 判据 = `a` 指向的类**在本文件已声明**；宽松判据会把 domain/imports 误认成个体。
  for (const [subj, stmts] of subjectMap) {
    // ⚠️ `bnodeId()` 返回的**是 `""` 不是 `null`**（空串 = 非空白节点）——
    //    这里必须比空串，写成 `!== null` 会**恒为真**，把每个主语都跳过
    //    （实测踩过：整表零个体，而症状只是"图上的实例框没了"，不报错）。
    if (bnodeId(subj) !== "") continue;
    const typeStmt = stmts.find((s) => s.predicate === RDF + "type");
    if (typeStmt === undefined) continue;
    const cls = stripDefaultPrefix(i2q(String(typeStmt.object), prefixes));
    // 排除本体自身与属性声明：它们不是个体
    if (cls === "owl:Ontology" || propIris.has(String(typeStmt.object))) continue;
    if (onto.types === undefined || onto.types[cls] === undefined) continue;

    const inst: InstanceDef = { id: stripDefaultPrefix(i2q(subj, prefixes)), ofClass: cls };
    const litOf = (p: string): string | undefined => {
      const hit = stmts.find((s) => s.predicate === p && s.objectType === "literal");
      return hit === undefined ? undefined : String(hit.object);
    };
    inst.label =
      litOf(RDFS + "label") ??
      litOf(SR + "trapName") ??
      litOf(SR + "name") ??
      // 兜底：**第一条字面量谓语**（实测 :KnownTrap 的个体只有 sr:trapName/sr:signature）
      stmts.find((s) => s.objectType === "literal" && !s.predicate.startsWith(RDF))?.object !== undefined
        ? String(stmts.find((s) => s.objectType === "literal" && !s.predicate.startsWith(RDF))!.object)
        : undefined;
    onto.instances!.push(inst);
  }

  return onto;
}

// ---- OntologyDefinition → Turtle emitter ----
export function ontoToTurtle(onto: OntologyDefinition, baseIri: string = "http://example.org/onto#"): string {
  const lines: string[] = [];
  const p = (s: string) => lines.push(s);

  p(`@prefix rdf: <${RDF}> .`);
  p(`@prefix rdfs: <${RDFS}> .`);
  p(`@prefix owl: <${OWL}> .`);
  p(`@prefix xsd: <${XSD}> .`);
  p(`@prefix sr: <${SR}> .`);
  p(`@prefix : <${baseIri}> .`);
  p("");

  // Helper
  function lit(v: string | number | boolean): string {
    if (typeof v === "string") return JSON.stringify(v);
    return String(v);
  }
  function semicolon(i: number, total: number): string {
    return i < total - 1 ? " ;" : " .";
  }
  // Wrap bare names with : prefix if they don't already have a prefix
  function qname(s: string): string {
    if (s.includes(":") || s.startsWith("<") || s.startsWith("_:")) return s;
    return ":" + s;
  }

  // Ontology header
  const headerStmts: string[] = [];
  headerStmts.push("a owl:Ontology");
  if (onto.name) headerStmts.push(`sr:name ${lit(onto.name)}`);
  if (onto.version) headerStmts.push(`owl:versionInfo ${lit(onto.version)}`);
  if (onto.imports && onto.imports.length > 0) {
    for (const imp of onto.imports) headerStmts.push(`owl:imports <${imp}>`);
  }
  for (let i = 0; i < headerStmts.length; i++) {
    if (i === 0) p(`:onto ${headerStmts[i]} ;`);
    else p(`    ${headerStmts[i]}${semicolon(i, headerStmts.length)}`);
  }
  p("");

  // Types
  const types = onto.types || {};
  for (const [name, td] of Object.entries(types)) {
    const stmts: string[] = [];
    stmts.push("a owl:Class");
    if (td.description) stmts.push(`rdfs:label ${lit(td.description)}`);
    if (td.superTypes) {
      for (const st of td.superTypes) stmts.push(`rdfs:subClassOf ${qname(st)}`);
    }
    if (td.rigidity) stmts.push(`sr:rigidity ${lit(td.rigidity)}`);
    if (td.identity) {
      for (const id of td.identity) stmts.push(`sr:identity ${qname(id)}`);
    }
    if (td.dependsOn) {
      for (const dep of td.dependsOn) stmts.push(`sr:dependsOn ${qname(dep)}`);
    }
    if (td.properties) {
      for (const [pname, pd] of Object.entries(td.properties)) {
        const pstmts: string[] = [];
        pstmts.push(`sr:name ${lit(pname)}`);
        pstmts.push(`sr:propType ${lit(pd.type)}`);
        if (pd.cardinality) pstmts.push(`sr:cardinality ${lit(pd.cardinality)}`);
        if (pd.values && pd.values.length > 0) pstmts.push(`sr:values (${pd.values.map(lit).join(" ")})`);
        stmts.push(`sr:property [\n      ${pstmts.join(" ;\n      ")}\n    ]`);
      }
    }
    if (td.axioms) {
      for (const ax of td.axioms) {
        const astmts: string[] = [];
        astmts.push(`sr:rule ${lit(ax)}`);
        stmts.push(`sr:axiom [\n      ${astmts.join(" ;\n      ")}\n    ]`);
      }
    }
    for (let i = 0; i < stmts.length; i++) {
      if (i === 0) p(`:${name} ${stmts[i]} ;`);
      else p(`    ${stmts[i]}${semicolon(i, stmts.length)}`);
    }
    p("");
  }

  // Relations
  const relations = onto.relations || {};
  for (const [name, rd] of Object.entries(relations)) {
    const stmts: string[] = [];
    const flags: string[] = [];
    stmts.push("a owl:ObjectProperty");
    if (rd.functional) flags.push("owl:FunctionalProperty");
    if (rd.transitive) flags.push("owl:TransitiveProperty");
    if (rd.symmetric) flags.push("owl:SymmetricProperty");
    if (flags.length > 0) stmts.push(`a ${flags.join(", ")}`);
    if (rd.domain) stmts.push(`rdfs:domain ${qname(rd.domain)}`);
    if (rd.range) stmts.push(`rdfs:range ${qname(rd.range)}`);
    if (rd.cardinality) stmts.push(`sr:cardinality ${lit(rd.cardinality)}`);
    for (let i = 0; i < stmts.length; i++) {
      if (i === 0) p(`:${name} ${stmts[i]} ;`);
      else p(`    ${stmts[i]}${semicolon(i, stmts.length)}`);
    }
    p("");
  }

  // Axioms
  const axioms = onto.axioms || [];
  for (const ax of axioms) {
    const astmts: string[] = [];
    if (ax.description) astmts.push(`sr:description ${lit(ax.description)}`);
    astmts.push(`sr:rule ${lit(ax.rule)}`);
    if (ax.type) astmts.push(`sr:axiomType ${lit(ax.type)}`);
    p(`:onto sr:axiom [`);
    for (let i = 0; i < astmts.length; i++) {
      // Never emit . inside blank nodes — the outer " ] ." handles termination
      p(`    ${astmts[i]}${i < astmts.length - 1 ? " ;" : ""}`);
    }
    p(`  ] .\n`);
  }

  return lines.join("\n");
}
