/**
 * validate.ts — 错误类型 MsmError、本体文件的加载/合并（含 imports 与环检测）与 M1–M10 结构校验 validateOnto。
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, TOP_SKILL, BASE, emitErr } from "./state.js";
import { parseTurtle, turtleToOnto } from "./turtle.js";
import { tokenize, AxiomParser, collectRefs } from "./axioms.js";
import type { OntologyDefinition } from "./types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ═══════════════════════════════════════════════════════════════════
// Error class
// ═══════════════════════════════════════════════════════════════════

export type Category = "user" | "system" | "operator" | "internal";

export class MsmError extends Error {
  constructor(
    public code: string,
    public category: Category,
    public message: string,
    public context: Record<string, unknown> = {},
    public remediation?: string,
    public cause?: unknown,
  ) {
    super(message);
    this.name = "MsmError";
  }

  toStderr(): string {
    const lines: string[] = [
      `[${this.code}]`,
      `  code: ${this.code}`,
      `  category: ${this.category}`,
      `  message: ${this.message}`,
      `  cause: ${this.cause !== undefined && this.cause !== ""
        ? (this.cause instanceof Error ? this.cause.message : String(this.cause))
        : "(no underlying cause)"}`,
    ];
    if (this.remediation) lines.push(`  remediation: ${this.remediation}`);
    if (Object.keys(this.context).length > 0) {
      lines.push(`  context: ${JSON.stringify(this.context)}`);
    }
    return lines.join("\n");
  }

  exitCode(): number {
    return { user: 1, system: 2, operator: 3, internal: 4 }[this.category];
  }
}

export function emitError(err: MsmError): void {
  emitErr(err.toStderr() + "\n");
}

// ═══════════════════════════════════════════════════════════════════
// Ontology load & validation
// ═══════════════════════════════════════════════════════════════════

export function findSerenityRoot(): string {
  // 改写 ③：ACC 侧由调用方给定容器根（插件装在宿主 profile 下，沿 __dirname 上溯是错的）
  if (ROOT !== undefined) return ROOT;
  let dir = resolve(__dirname, "..", "..", "..");
  const maxDepth = 20;
  for (let i = 0; i < maxDepth; i++) {
    const marker = resolve(dir, ".opencode", "skills", TOP_SKILL, "SKILL.md");
    if (existsSync(marker)) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new MsmError(
    "HOME_ROOT_NOT_FOUND",
    "system",
    "Cannot locate serenity root",
    { startDir: __dirname, topSkill: TOP_SKILL },
    "Pass the container root via runOntologyCli(argv, { cwd }) — or run from inside the container workspace",
  );
}

export function loadOntoFile(filePath: string): { onto: OntologyDefinition; raw: string } {
  const absPath = resolve(BASE, filePath);
  if (!existsSync(absPath)) {
    throw new MsmError(
      "ONTO_FILE_NOT_FOUND",
      "system",
      `Ontology file not found: ${absPath}`,
      { path: absPath },
      "Check the file path",
    );
  }
  let raw: string;
  try {
    raw = readFileSync(absPath, "utf-8");
  } catch (err) {
    throw new MsmError(
      "ONTO_PARSE_ERROR",
      "system",
      `Failed to read file: ${absPath}`,
      { path: absPath },
      undefined,
      err,
    );
  }
  const result = parseTurtle(raw);
  if (result.errors.length > 0) {
    throw new MsmError(
      "ONTO_PARSE_ERROR",
      "system",
      `Failed to parse Turtle: ${absPath}\n  ${result.errors.join("\n  ")}`,
      { path: absPath, errors: result.errors },
      "Check Turtle syntax",
    );
  }
  const onto = turtleToOnto(result);
  return { onto, raw };
}

export function loadOntoFileWithImports(
  filePath: string,
  visited: Set<string> = new Set(),
): OntologyDefinition {
  const absPath = resolve(BASE, filePath);
  if (visited.has(absPath)) {
    throw new MsmError(
      "ONTO_VALIDATION_FAILED",
      "user",
      `Circular import detected: ${absPath}`,
      { path: absPath, chain: [...visited, absPath] },
      "Remove the circular dependency in imports",
    );
  }
  visited.add(absPath);

  const { onto: local } = loadOntoFile(absPath);
  const baseDir = dirname(absPath);
  const merged = local.imports && local.imports.length > 0
    ? deepMergeOntoList(local.imports.map((imp) => {
        const impPath = resolve(baseDir, imp);
        return loadOntoFileWithImports(impPath, new Set(visited));
      }))
    : emptyOnto();

  return deepMergeOnto(merged, local);
}

function emptyOnto(): OntologyDefinition {
  return { types: {}, relations: {}, axioms: [], imports: [] };
}

function deepMergeOnto(base: OntologyDefinition, overlay: OntologyDefinition): OntologyDefinition {
  return {
    name: overlay.name !== undefined ? overlay.name : base.name,
    version: overlay.version !== undefined ? overlay.version : base.version,
    imports: [...(base.imports || []), ...(overlay.imports || [])],
    types: { ...(base.types || {}), ...(overlay.types || {}) },
    relations: { ...(base.relations || {}), ...(overlay.relations || {}) },
    axioms: [...(base.axioms || []), ...(overlay.axioms || [])],
  };
}

function deepMergeOntoList(ontos: OntologyDefinition[]): OntologyDefinition {
  return ontos.reduce((acc, o) => deepMergeOnto(acc, o), emptyOnto());
}

// M1-M9 validation checks
export interface CheckIssue {
  check: string;
  severity: "error" | "warning";
  message: string;
}

export function validateOnto(onto: OntologyDefinition, level: "normal" | "strict"): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const types = onto.types || {};
  const relations = onto.relations || {};
  const axioms = onto.axioms || [];
  const typeNames = new Set(Object.keys(types));
  const relNames = new Set(Object.keys(relations));

  // M1: Referential Integrity
  for (const [name, td] of Object.entries(types)) {
    for (const st of td.superTypes || []) {
      if (!typeNames.has(st)) {
        issues.push({
          check: "M1", severity: "error",
          message: `Type "${name}" superType "${st}" does not exist`,
        });
      }
    }
    for (const dep of td.dependsOn || []) {
      if (!typeNames.has(dep)) {
        issues.push({
          check: "M1", severity: "error",
          message: `Type "${name}" dependsOn "${dep}" which does not exist`,
        });
      }
    }
  }
  for (const [name, rd] of Object.entries(relations)) {
    if (rd.domain && !typeNames.has(rd.domain)) {
      issues.push({
        check: "M1", severity: "error",
        message: `Relation "${name}" domain "${rd.domain}" does not exist`,
      });
    }
    if (rd.range && !typeNames.has(rd.range)) {
      issues.push({
        check: "M1", severity: "error",
        message: `Relation "${name}" range "${rd.range}" does not exist`,
      });
    }
  }

  // M2: Taxonomy Acyclicity
  function detectCycle(typeName: string, visiting: Set<string> = new Set()): boolean {
    if (visiting.has(typeName)) return true;
    visiting.add(typeName);
    const td = types[typeName];
    if (td?.superTypes) {
      for (const st of td.superTypes) {
        if (typeNames.has(st) && detectCycle(st, new Set(visiting))) return true;
      }
    }
    return false;
  }
  for (const tn of typeNames) {
    if (detectCycle(tn)) {
      issues.push({
        check: "M2", severity: "error",
        message: `Inheritance cycle detected involving type "${tn}"`,
      });
      break;
    }
  }

  // M3: Rigidity Inheritance (child cannot be MORE rigid than parent)
  // rigid > anti-rigid > semi-rigid (rigid = strongest constraint)
  for (const [name, td] of Object.entries(types)) {
    if (td.superTypes && td.rigidity) {
      for (const st of td.superTypes) {
        const parent = types[st];
        if (parent?.rigidity) {
          // Child must not be rigid when parent is anti-rigid or semi-rigid
          if (td.rigidity === "rigid" && parent.rigidity !== "rigid") {
            issues.push({
              check: "M3", severity: "error",
              message: `Type "${name}" is rigid but parent "${st}" is ${parent.rigidity} — child cannot be more rigid than parent`,
            });
          }
        }
      }
    }
  }

  // M4: Identity Presence — all rigid types must have identity (own or inherited)
  function getIdentity(typeName: string): string[] | undefined {
    const td = types[typeName];
    if (!td) return undefined;
    if (td.identity && td.identity.length > 0) return td.identity;
    // Inherit from parent
    if (td.superTypes) {
      for (const st of td.superTypes) {
        const inherited = typeNames.has(st) ? getIdentity(st) : undefined;
        if (inherited) return inherited;
      }
    }
    return undefined;
  }
  for (const [name, td] of Object.entries(types)) {
    if (td.rigidity === "rigid") {
      const id = getIdentity(name);
      if (!id || id.length === 0) {
        issues.push({
          check: "M4", severity: "warning",
          message: `Type "${name}" is rigid but has no identity criteria (own or inherited)`,
        });
      }
    }
  }

  // M5: Dependency Acyclicity
  function detectDepCycle(typeName: string, visiting: Set<string> = new Set()): boolean {
    if (visiting.has(typeName)) return true;
    visiting.add(typeName);
    const td = types[typeName];
    if (td?.dependsOn) {
      for (const dep of td.dependsOn) {
        if (typeNames.has(dep) && detectDepCycle(dep, new Set(visiting))) return true;
      }
    }
    return false;
  }
  for (const tn of typeNames) {
    if (detectDepCycle(tn)) {
      issues.push({
        check: "M5", severity: "error",
        message: `Dependency cycle detected involving type "${tn}"`,
      });
      break;
    }
  }

  // M6: Cardinality Consistency
  for (const [name, rd] of Object.entries(relations)) {
    if (rd.functional) {
      const card = rd.cardinality || "";
      // Check if cardinality explicitly allows multiple values
      const allowsMultiple =
        // "min N" where N >= 2
        /min\s+(\d+)/.test(card) && parseInt(card.match(/min\s+(\d+)/)![1]!, 10) >= 2 ||
        // starts with 2-9 (e.g. "2..*")
        /^[2-9]/.test(card) ||
        // range like "1..N" where N >= 2 or "*"
        /\.\.\*/.test(card) ||
        /\.\.[2-9]/.test(card);
      if (allowsMultiple) {
        issues.push({
          check: "M6", severity: "error",
          message: `Relation "${name}" is functional but cardinality "${card}" allows multiple values`,
        });
      }
    }
  }

  // M7: Enum Coverage
  for (const [typeName, td] of Object.entries(types)) {
    if (td.properties) {
      for (const [propName, pd] of Object.entries(td.properties)) {
        if (pd.type === "enum" && (!pd.values || pd.values.length === 0)) {
          issues.push({
            check: "M7", severity: "error",
            message: `Type "${typeName}" property "${propName}" is enum but has no values`,
          });
        }
      }
    }
  }

  // M8: Axiom Syntax
  for (let i = 0; i < axioms.length; i++) {
    const ax = axioms[i]!;
    if (!ax.rule || ax.rule.trim() === "") continue;
    const { errors: parseErrors } = tokenize(ax.rule);
    if (parseErrors.length > 0) {
      issues.push({
        check: "M8", severity: "error",
        message: `Axiom #${i + 1} tokenization error: ${parseErrors[0]!.message}`,
      });
      continue;
    }
    const { tokens } = tokenize(ax.rule);
    const parser = new AxiomParser(tokens);
    const result = parser.parse();
    if (parser.errors.length > 0 || !result.ast) {
      for (const e of parser.errors) {
        issues.push({
          check: "M8", severity: "error",
          message: `Axiom #${i + 1} parse error at pos ${e.pos}: ${e.message}`,
        });
      }
    }
  }

  // M9: Axiom Reference Check
  for (let i = 0; i < axioms.length; i++) {
    const ax = axioms[i]!;
    if (!ax.rule || ax.rule.trim() === "") continue;
    const { tokens } = tokenize(ax.rule);
    const parser = new AxiomParser(tokens);
    const result = parser.parse();
    if (!result.ast || parser.errors.length > 0) continue;

    const refs = collectRefs(result.ast);
    for (const ref of refs) {
      const name = ref.path[0];
      // Only flag multi-segment paths (Type.prop) or quantifier types
      if (ref.kind === "property" && ref.path.length >= 2) {
        if (name && !typeNames.has(name) && !relNames.has(name)) {
          issues.push({
            check: "M9", severity: "warning",
            message: `Axiom #${i + 1} references unknown type "${name}" in "${ref.path.join(".")}"`,
          });
        }
      }
      if (ref.kind === "type") {
        if (name && !typeNames.has(name)) {
          issues.push({
            check: "M9", severity: "error",
            message: `Axiom #${i + 1} quantifier references unknown type "${name}"`,
          });
        }
      }
      if (ref.kind === "unknown") {
        if (name && !typeNames.has(name) && !relNames.has(name)) {
          // Function calls like occupies(...) might be relation names
        }
      }
    }
  }

  return issues;
}
