/**
 * commands.ts — 六个子命令的实现：init / check / explain / verify / review / compliance（判据与输出文案逐字保留）。
 */

import { readFileSync, existsSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
import { emit, emitErr, BASE, TOP_SKILL } from "./state.js";
import { MsmError, findSerenityRoot, loadOntoFile, loadOntoFileWithImports, validateOnto, type CheckIssue } from "./validate.js";
import { ontoToTurtle } from "./turtle.js";
import { tokenize, AxiomParser, collectRefs, type ExprNode } from "./axioms.js";
import type { OntologyDefinition } from "./types.js";

// ═══════════════════════════════════════════════════════════════════
// subcommand: init
// ═══════════════════════════════════════════════════════════════════

const HOSPITAL_TEMPLATE = ontoToTurtle({
  name: "hospital-domain",
  version: "0.1.0",
  types: {
    Person: { description: "A human being", rigidity: "rigid", identity: ["nhsNumber"], properties: { nhsNumber: { type: "string", cardinality: "exactly 1" }, name: { type: "string", cardinality: "exactly 1" }, dateOfBirth: { type: "date", cardinality: "exactly 1" } } },
    Patient: { superTypes: ["Person"], rigidity: "anti-rigid", dependsOn: ["Admission"], properties: { status: { type: "enum", values: ["admitted", "under_treatment", "discharged", "closed"], cardinality: "exactly 1" } } },
    Ward: { description: "A physical location housing beds", rigidity: "rigid", identity: ["wardCode"], properties: { wardCode: { type: "string", cardinality: "exactly 1" }, bedCapacity: { type: "integer", cardinality: "exactly 1" }, status: { type: "enum", values: ["open", "full", "closed"], cardinality: "exactly 1" } } },
    Bed: { description: "A bed within a ward", rigidity: "rigid", identity: ["ward", "bedNumber"], properties: { bedNumber: { type: "integer", cardinality: "exactly 1" } } },
    Admission: { description: "An event of a Patient being admitted", rigidity: "rigid", properties: { admissionDate: { type: "datetime", cardinality: "exactly 1" }, dischargeDate: { type: "datetime", cardinality: "max 1" } } },
  },
  relations: {
    admittedTo: { domain: "Patient", range: "Ward", cardinality: "exactly 1", functional: true },
    admittedAs: { domain: "Admission", range: "Patient", cardinality: "exactly 1", functional: true },
    contains: { domain: "Ward", range: "Bed", cardinality: "min 0" },
    occupies: { domain: "Patient", range: "Bed", cardinality: "max 1" },
  },
  axioms: [
    { description: "Discharge date must be after admission date", rule: "Admission.dischargeDate > Admission.admissionDate", type: "temporal" },
    { description: "Only admitted patients can occupy a bed", rule: "occupies(patient, bed) implies admittedTo(patient, ward) and contains(ward, bed)", type: "dependency" },
    { description: "Closed ward has no patients", rule: "Ward.status == 'closed' implies not exists p in Patient: admittedTo(p, ward)", type: "state" },
  ],
});

const MINIMAL_TEMPLATE = ontoToTurtle({
  name: "example-domain",
  version: "0.1.0",
  types: { Thing: { description: "A generic entity", rigidity: "rigid", identity: ["name"], properties: { name: { type: "string", cardinality: "exactly 1" } } } },
  relations: {},
  axioms: [],
});

export function cmdInit(args: string[]): void {
  if (args.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING",
      "user",
      "init requires a file path",
      { validArgs: ["<path>"] },
      "Usage: ontology init <path> [--template minimal|full]",
    );
  }

  let filePath = resolve(BASE, args[0]!);
  if (!filePath.endsWith(".ttl")) {
    filePath += ".ttl";
  }
  let template = "full";

  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--template" && i + 1 < args.length) {
      template = args[i + 1]!;
      i++;
    } else if (args[i]!.startsWith("--template=")) {
      template = args[i]!.slice("--template=".length);
    } else if (args[i]!.startsWith("-")) {
      throw new MsmError(
        "PARAMETER_INVALID_VALUE",
        "user",
        `Unknown flag: ${args[i]}`,
        { flag: args[i], validFlags: ["--template <minimal|full>"] },
        "Usage: ontology init <path> [--template minimal|full]",
      );
    }
  }

  if (template !== "minimal" && template !== "full") {
    throw new MsmError(
      "PARAMETER_INVALID_VALUE",
      "user",
      `Unknown template: ${template}`,
      { template, valid: ["minimal", "full"] },
      "Use --template minimal or --template full",
    );
  }

  const content = template === "minimal" ? MINIMAL_TEMPLATE : HOSPITAL_TEMPLATE;

  if (existsSync(filePath)) {
    throw new MsmError(
      "PARAMETER_INVALID_VALUE",
      "user",
      `File already exists: ${filePath}`,
      { path: filePath },
      "Use a different path or remove the existing file",
    );
  }

  try {
    writeFileSync(filePath, content, "utf-8");
  } catch (err) {
    throw new MsmError(
      "ONTO_PARSE_ERROR",
      "system",
      `Failed to write file: ${filePath}`,
      { path: filePath },
      undefined,
      err,
    );
  }

  emit(`Ontology template created at: ${filePath}\n`);
  emit(`Template: ${template}\n`);
}

// ═══════════════════════════════════════════════════════════════════
// subcommand: check
// ═══════════════════════════════════════════════════════════════════

export function cmdCheck(args: string[]): void {
  if (args.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING",
      "user",
      "check requires a file path",
      { validArgs: ["<path>"] },
      "Usage: ontology check <path> [--level normal|strict]",
    );
  }

  const filePath = args[0]!;
  let level: "normal" | "strict" = "normal";
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--level" && i + 1 < args.length) {
      const v = args[i + 1];
      if (v !== "normal" && v !== "strict") {
        throw new MsmError(
          "PARAMETER_INVALID_VALUE",
          "user",
          `Unknown level: ${v}`,
          { level: v, valid: ["normal", "strict"] },
          "Use --level normal or --level strict",
        );
      }
      level = v;
      i++;
    } else if (args[i]!.startsWith("--level=")) {
      const v = args[i]!.slice("--level=".length);
      if (v !== "normal" && v !== "strict") {
        throw new MsmError(
          "PARAMETER_INVALID_VALUE",
          "user",
          `Unknown level: ${v}`,
          { level: v, valid: ["normal", "strict"] },
          "Use --level normal or --level strict",
        );
      }
      level = v;
    } else if (args[i]!.startsWith("-")) {
      throw new MsmError(
        "PARAMETER_INVALID_VALUE",
        "user",
        `Unknown flag: ${args[i]}`,
        { flag: args[i], validFlags: ["--level <normal|strict>"] },
        "Usage: ontology check <path> [--level normal|strict]",
      );
    }
  }

  let onto: OntologyDefinition;
  let issues: CheckIssue[] = [];

  try {
    onto = loadOntoFileWithImports(filePath);
  } catch (err) {
    if (err instanceof MsmError && err.code === "ONTO_VALIDATION_FAILED" && err.message.startsWith("Circular import")) {
      // Circular import — report and throw
      throw err;
    }
    // M10: import file error
    issues.push({
      check: "M10", severity: "error",
      message: err instanceof MsmError ? err.message : String(err),
    });
    // Fall back to loading just this file (no imports)
    onto = loadOntoFile(filePath).onto;
  }

  issues = [...issues, ...validateOnto(onto, level)];

  emit(`\nOntology Validation: ${onto.name || filePath}\n`);
  emit("=".repeat(60) + "\n");

  if (issues.length === 0) {
    emit("All checks passed.\n");
    return;
  }

  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");

  emit(`\nErrors: ${errors.length}, Warnings: ${warnings.length}\n\n`);

  for (const issue of issues) {
    const icon = issue.severity === "error" ? "ERR" : "WRN";
    emit(`  ${icon} [${issue.check}] ${issue.message}\n`);
  }

  if (level === "strict") {
    emit(`\n── Strict mode — LLM review suggestions ──\n`);
    emit(`  (Run through LLM for L1-L5 semantic checks)\n`);
    printLlmReviewHints(onto, issues);
  }

  if (errors.length > 0) {
    throw new MsmError(
      "ONTO_VALIDATION_FAILED",
      "user",
      `Validation failed: ${errors.length} error(s), ${warnings.length} warning(s)`,
      { errors: errors.length, warnings: warnings.length },
      "Fix the errors listed above and re-run check",
    );
  }
}

function printLlmReviewHints(onto: OntologyDefinition, issues: CheckIssue[]): void {
  const types = onto.types || {};

  // L1: Rigidity review hints
  for (const [name, td] of Object.entries(types)) {
    if (!td.rigidity) {
      emit(`  [L1] Type "${name}" has no rigidity label — should it be rigid or anti-rigid?\n`);
    }
  }

  // L2: Missing constraints detection
  emit(`  [L2] Review axioms for domain completeness — are there missing temporal or state constraints?\n`);

  // L3: Identity adequacy
  for (const [name, td] of Object.entries(types)) {
    if (td.rigidity === "rigid" && td.identity && td.identity.length === 1) {
      emit(`  [L3] Type "${name}" identity: ${td.identity.join(", ")} — is this sufficient for uniqueness?\n`);
    }
  }

  // L4: Type semantics
  const typeNames = Object.keys(types);
  if (typeNames.length > 0) {
    emit(`  [L4] Review types: ${typeNames.join(", ")} — are there missing distinctions?\n`);
  }

  // L5: Missing types in axioms
  const axiomDescription = (onto.axioms || []).map((a) => a.description || a.rule).join("; ");
  if (axiomDescription) {
    emit(`  [L5] Axioms reference concepts — review if all referenced entities are defined\n`);
  }
}

// ═══════════════════════════════════════════════════════════════════
// subcommand: explain (Semi-Mech — outputs structured data for LLM)
// ═══════════════════════════════════════════════════════════════════

/**
 * Markdown **表格单元**转义（`explain` 的类型表用）。
 *
 * 🔴 为什么必须有：描述是**任意散文**，而表格行由 `|` 分列、由换行断行 ⇒
 *  - 描述里出现 `|`（本容器实测有：`sr:identity` 一类规则句、A45 探针注释都带）
 *    ⇒ **当场多切一列**，整表错位；
 *  - 描述跨多行 ⇒ **断行**，表格结构直接散架。
 * 两处都是"看着还能读、其实已经错位"的形态 ⇒ 在**唯一出口**统一处理，不指望作者自律。
 */
function mdCell(v: string | undefined): string {
  if (v === undefined || v === "") return "-";
  return v.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function cmdExplain(args: string[]): void {
  if (args.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING",
      "user",
      "explain requires a file path",
      { validArgs: ["<path>"] },
      "Usage: ontology explain <path>",
    );
  }

  const filePath = args[0]!;
  const { onto } = loadOntoFile(filePath);
  const merged = onto.imports && onto.imports.length > 0
    ? loadOntoFileWithImports(filePath)
    : onto;

  emit(`## Ontology: ${onto.name || filePath}\n`);
  if (onto.version) emit(`Version: ${onto.version}\n`);
  if (onto.imports && onto.imports.length > 0) {
    emit(`Imports: ${onto.imports.join(", ")}\n`);
  }

  // Type hierarchy
  const types = merged.types || {};
  const typeNames = Object.keys(types);
  emit(`\n### Types (${typeNames.length})\n\n`);
  emit("| Type | SuperTypes | Rigidity | Properties | Description |\n");
  emit("|------|-----------|----------|------------|-------------|\n");
  for (const [name, td] of Object.entries(types)) {
    const st = (td.superTypes || []).join(", ") || "-";
    const rig = td.rigidity || "-";
    const props = td.properties ? Object.keys(td.properties).join(", ") : "-";
    emit(`| ${name} | ${st} | ${rig} | ${props} | ${mdCell(td.description)} |\n`);
  }

  // Relations
  const relations = merged.relations || {};
  if (Object.keys(relations).length > 0) {
    emit(`\n### Relations\n\n`);
    emit("| Name | Domain | Range | Cardinality | Flags |\n");
    emit("|------|--------|-------|-------------|-------|\n");
    for (const [name, rd] of Object.entries(relations)) {
      const flags: string[] = [];
      if (rd.functional) flags.push("functional");
      if (rd.transitive) flags.push("transitive");
      if (rd.symmetric) flags.push("symmetric");
      emit(`| ${name} | ${rd.domain || "-"} | ${rd.range || "-"} | ${rd.cardinality || "-"} | ${flags.join(", ") || "-"} |\n`);
    }
  }

  // Axioms
  const axioms = merged.axioms || [];
  if (axioms.length > 0) {
    emit(`\n### Axioms (${axioms.length})\n\n`);
    for (const ax of axioms) {
      emit(`- ${ax.description || "(no description)"}: \`${ax.rule}\` [${ax.type || "rule"}]\n`);
    }
  }

  // Dependency graph
  emit(`\n### Dependency Graph\n\n`);
  for (const [name, td] of Object.entries(merged.types || {})) {
    const deps: string[] = [];
    if (td.superTypes) deps.push(...td.superTypes.map((s) => `"${name}" -> "${s}" [label="isa"]`));
    if (td.dependsOn) deps.push(...td.dependsOn.map((d) => `"${name}" -> "${d}" [label="depends"]`));
    deps.forEach((d) => emit(`  ${d}\n`));
  }
}

// ═══════════════════════════════════════════════════════════════════
// subcommand: verify (runtime compliance against ontology)
// ═══════════════════════════════════════════════════════════════════

interface VerifyIssue {
  check: string;
  // V3/V4 会产出 "info" 级条目（非阻断，仅告知）——联合类型补全，判决逻辑与文案均未改
  severity: "error" | "warning" | "info";
  message: string;
}

function pascalToKebab(name: string): string {
  return name.replace(/([A-Z])/g, "-$1").toLowerCase().replace(/^-/, "");
}

function isConcreteSkill(typeName: string, onto: OntologyDefinition): boolean {
  if (typeName === "Skill" || typeName === "SystemComponent" || typeName === "AccBuiltin") return false;
  const td = onto.types?.[typeName];
  if (!td) return false;
  const st = td.superTypes || [];
  return st.includes("Skill");
}

function getOntoSkillList(onto: OntologyDefinition): string[] {
  return Object.keys(onto.types || {}).filter((n) => isConcreteSkill(n, onto));
}

/**
 * 🔴 2026-10-11（v1.52.2）：**注册表路径的唯一出口**。
 * 此前这条路径在 `cmdCompliance` 的文案里是对的、在 `loadMechRegistry` 里漏了 `references/`——
 * **同一事实写两遍就必然漂移**。⇒ 抽成一个函数，谁要用谁来取。
 */
function mechRegistryPath(rootPath: string): string {
  return join(rootPath, ".opencode", "skills", TOP_SKILL, "references", "mech-registry.json");
}

function loadMechRegistry(rootPath: string): Record<string, { skill: string }> {
  // 🔴 本函数原有两个**叠加的静默缺陷**（形态相同：读不到 ⇒ 返回 {} ⇒ 上层打印"没有文件"）：
  //   ① 路径漏 `references/` 段 —— 已修（见上 mechRegistryPath）
  //   ② **顶层键找错** —— 真实文件是 `{ version, description, entries: [...] }`，
  //      而这里只找 `raw.msms` ⇒ `entries = raw`（**整个对象**）⇒ `Object.values` 出来的
  //      每个值都没有 `.name` ⇒ **result = {}** ⇒ 与"文件不存在"**完全同形**。
  //   ⚠️ **实测教训：修 ① 不够** —— 只修路径时，`verify` **照样**打印「check skipped」。
  //      是"对真实注册表"的那条断言把它逼出来的（合成 fixture 永远过不了这一关）。
  const regPath = mechRegistryPath(rootPath);
  if (!existsSync(regPath)) return {};
  try {
    const raw = JSON.parse(readFileSync(regPath, "utf-8"));
    const list = Array.isArray(raw) ? raw : raw.entries || raw.msms || [];
    const result: Record<string, { skill: string }> = {};
    for (const e of Array.isArray(list) ? list : Object.values(list as object)) {
      if (e && typeof e === "object" && typeof (e as { name?: unknown }).name === "string") {
        const it = e as { name: string; skill?: string };
        result[it.name] = { skill: it.skill || "" };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function cmdVerify(args: string[]): void {
  if (args.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING", "user",
      "verify requires a file path",
      { validArgs: ["<path>"] },
      "Usage: ontology verify <path> [--level operational|continuity|full]",
    );
  }

  const filePath = args[0]!;
  let level = "operational";
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--level" && i + 1 < args.length) {
      const v = args[i + 1];
      if (v !== "operational" && v !== "continuity" && v !== "full") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown level: ${v}`, {}, "Use --level operational|continuity|full");
      }
      level = v;
      i++;
    } else if (args[i]!.startsWith("--level=")) {
      const v = args[i]!.slice("--level=".length);
      if (v !== "operational" && v !== "continuity" && v !== "full") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown level: ${v}`, {}, "Use --level operational|continuity|full");
      }
      level = v;
    }
  }

  const runOperational = level === "operational" || level === "full";
  const runContinuity = level === "continuity" || level === "full";

  const rootPath = findSerenityRoot();
  let onto: OntologyDefinition;
  try {
    onto = loadOntoFileWithImports(filePath);
  } catch (err) {
    onto = loadOntoFile(filePath).onto;
  }

  const issues: VerifyIssue[] = [];
  const ontoSkills = new Set(getOntoSkillList(onto));

  // ─── V1: Skill directory existence ─────────────────────────────
  const skillsDir = join(rootPath, ".opencode", "skills");
  const actualDirs = existsSync(skillsDir)
    ? readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
    : [];

  const declaredSkills: string[] = [];
  for (const typeName of ontoSkills) {
    const kebab = pascalToKebab(typeName);
    declaredSkills.push(kebab);
    const skillMdPath = join(skillsDir, kebab, "SKILL.md");
    if (runOperational && !existsSync(skillMdPath)) {
      issues.push({
        check: "V1", severity: "warning",
        message: `Ontology declares "${typeName}" but "${kebab}/SKILL.md" not found`,
      });
    }
  }

  // ─── V2: Orphan directories ────────────────────────────────────
  if (runOperational) {
    for (const dir of actualDirs) {
      if (!declaredSkills.includes(dir)) {
        issues.push({
          check: "V2", severity: "warning",
          message: `Directory ".opencode/skills/${dir}/" exists but no ontology type declares it`,
        });
      }
    }
  }

  // ─── V3: MSM registration consistency ──────────────────────────
  if (runOperational) {
    const reg = loadMechRegistry(rootPath);
    if (Object.keys(reg).length > 0) {
      for (const [msmName, info] of Object.entries(reg)) {
        if (info.skill) {
          const kebab = info.skill;
          if (!declaredSkills.includes(kebab) && !actualDirs.includes(kebab)) {
            // skill not in ontology → may be inherited
          }
          if (!actualDirs.includes(kebab)) {
            issues.push({
              check: "V3", severity: "error",
              message: `MSM "${msmName}" registered under skill "${kebab}" but directory not found`,
            });
          }
        }
      }
    } else if (!existsSync(mechRegistryPath(rootPath))) {
      issues.push({
        check: "V3", severity: "info",
        message: "No mech-registry.json found — MSM registration check skipped (MSMs managed by ACC at runtime)",
      });
    } else {
      // 🔴 文件**在**、却一条都读不出来 ⇒ **绝不能说成"没有文件"**：那正是本函数两次静默失效的形态
      //   （路径漏段 ／ 顶层键找错）。这条从 info 升为 **error**：检查**没跑成**必须响。
      issues.push({
        check: "V3", severity: "error",
        message: `mech-registry.json exists at ${mechRegistryPath(rootPath)} but yielded 0 readable entries`
          + ` — MSM registration check **could not run**（这不是"没有文件"，是"读了但读不出来"）`,
      });
    }
  }

  // ─── V4: Session health ────────────────────────────────────────
  if (runContinuity) {
    const sessionsDir = join(rootPath, "AGENT_SESSIONS");
    if (existsSync(sessionsDir)) {
      const sessionDirs = readdirSync(sessionsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name);
      const goals: string[] = [];
      for (const sd of sessionDirs) {
        const smPath = join(sessionsDir, sd, "SESSION.md");
        if (existsSync(smPath)) {
          try {
            const content = readFileSync(smPath, "utf-8");
            const goalMatch = content.match(/## Goal\n(.+)/);
            if (goalMatch) goals.push(goalMatch[1]!.trim());
          } catch { /* skip unreadable */ }
        }
      }

      // V4a: duplicate goals
      const seen = new Set<string>();
      for (const g of goals) {
        if (seen.has(g)) {
          issues.push({
            check: "V4", severity: "warning",
            message: `Duplicate session goal: "${g}" — potential entropy duplication`,
          });
        }
        seen.add(g);
      }

      // V4b: session count
      issues.push({
        check: "V4", severity: sessionDirs.length > 100 ? "warning" : "info",
        message: `Session count: ${sessionDirs.length} — ` +
          (sessionDirs.length > 100 ? "consider archiving old sessions to reduce H_op" : "within normal range"),
      });

      // V4c: stale sessions (no recent SESSION.md update)
      let staleCount = 0;
      const now = Date.now();
      for (const sd of sessionDirs) {
        const smPath = join(sessionsDir, sd, "SESSION.md");
        if (existsSync(smPath)) {
          try {
            const stat = readFileSync(smPath); // dummy read to check existence
            // mtime check requires fs.statSync which we don't import — skip for now
          } catch { staleCount++; }
        }
      }
    }
  }

  // ─── Output ────────────────────────────────────────────────────
  emit(`\nOntology Compliance Verification: ${onto.name || filePath}\n`);
  emit("=".repeat(60) + "\n");
  emit(`Level: ${level}\n`);
  emit(`Ontology skills declared: ${ontoSkills.size}\n`);
  emit(`Actual skill dirs found: ${actualDirs.length}\n\n`);

  if (issues.length === 0) {
    emit("All compliance checks passed.\n");
    return;
  }

  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const info = issues.filter((i) => i.severity === "info");

  emit(`Errors: ${errors.length}, Warnings: ${warnings.length}, Info: ${info.length}\n\n`);

  for (const issue of issues) {
    const icon = issue.severity === "error" ? "ERR" : issue.severity === "warning" ? "WRN" : "INF";
    emit(`  ${icon} [${issue.check}] ${issue.message}\n`);
  }

  if (errors.length > 0) {
    throw new MsmError(
      "ONTO_VALIDATION_FAILED", "user",
      `Compliance verification found ${errors.length} error(s)`,
      { errors: errors.length, warnings: warnings.length },
      "Fix the errors listed above",
    );
  }
}

// ═══════════════════════════════════════════════════════════════════
// subcommand: review — LLM-driven semantic review prompt generator
// ═══════════════════════════════════════════════════════════════════

interface ReviewDimension {
  id: string;
  name: string;
  description: string;
  checklist: string[];
}

const REVIEW_DIMENSIONS: ReviewDimension[] = [
  {
    id: "D1", name: "Type Semantics",
    description: "Are type names, descriptions, and domain boundaries clear and correct?",
    checklist: [
      "Are all type names unambiguous within the domain vocabulary?",
      "Do descriptions clearly demarcate what IS and IS NOT an instance of this type?",
      "Are there types that should be split into finer-grained subtypes (under-modeled)?",
      "Are there types that should be merged (over-modeled, redundant distinctions)?",
      "Are type names consistent with domain conventions (e.g. singular nouns, no verb phrases)?",
    ],
  },
  {
    id: "D2", name: "Taxonomy Quality",
    description: "Is the subclass hierarchy logically sound and semantically defensible?",
    checklist: [
      "Does every superType relation satisfy the 'is-a' test (every X is-a Y in all contexts)?",
      "Are there missing superType links (concepts that should be generalized)?",
      "Are there incorrect superType links (passes structural check but fails semantic 'is-a')?",
      "Are types that should be disjoint from each other declared as disjoint?",
      "Does the taxonomy depth justify itself (3-7 levels is typical for domain ontologies)?",
    ],
  },
  {
    id: "D3", name: "Rigidity Audit",
    description: "Is every rigidity assignment (rigid/anti-rigid/semi-rigid) justified?",
    checklist: [
      "For each 'rigid' type: would removing this property destroy the entity's identity?",
      "For each 'anti-rigid' type: is it a role/stage/state that the same entity can stop being?",
      "For types with no rigidity label: what should it be and why?",
      "Does the rigidity inheritance hold — is any child more rigid than its parent? (M3 catches this)",
      "Are there 'semi-rigid' types where rigid or anti-rigid would be more appropriate?",
    ],
  },
  {
    id: "D4", name: "Identity Criteria",
    description: "Are identity criteria sufficient to guarantee uniqueness for rigid types?",
    checklist: [
      "For each rigid type: do the identity keys actually guarantee uniqueness?",
      "Are identity keys external (natural keys like NHS number) or internal (surrogate)? Prefer natural.",
      "Are there types that depend on mutable properties for identity (anti-pattern)?",
      "For types with a single identity property: could there be edge cases where it's not unique?",
      "Are identity criteria inherited correctly from superTypes?",
    ],
  },
  {
    id: "D5", name: "Relation Semantics",
    description: "Do relations accurately model real-world connections between entities?",
    checklist: [
      "Does every relation have a clear real-world interpretation (not just a technical link)?",
      "Are domain and range constraints correct — could any non-domain instance legitimately participate?",
      "Are property characteristics (functional/transitive/symmetric/etc.) consistent with reality?",
      "Are there missing relations between types that should be connected?",
      "Do cardinality constraints match what's physically possible in the domain?",
    ],
  },
  {
    id: "D6", name: "Axiom Completeness & Correctness",
    description: "Do axioms capture the right constraints, and are there gaps?",
    checklist: [
      "Are all axioms logically sound (no contradictions, no tautologies)?",
      "Are there missing temporal constraints (sequencing rules like 'discharge must follow admission')?",
      "Are there missing state constraints (mutual exclusion, preconditions, invariants)?",
      "Are there missing dependency constraints (an entity's existence depends on another)?",
      "Are there missing cardinality constraints on the instance level (not just relation level)?",
      "Do axioms reference only defined types and relations (M9 catches this)?",
    ],
  },
  {
    id: "D7", name: "Domain Completeness",
    description: "What important concepts or constraints are missing from this ontology?",
    checklist: [
      "What real-world entities in this domain have NOT been modeled?",
      "What relationships between existing types are unrepresented?",
      "What temporal aspects (lifecycle stages, state machines) are missing?",
      "What edge cases (exceptions, rare events) should be representable?",
      "Is the ontology wide enough for its stated purpose, or too narrow?",
      "Is it deep enough (sufficient type granularity), or too shallow?",
    ],
  },
  {
    id: "D8", name: "OntoClean Deep Review",
    description: "Apply OntoClean meta-property analysis to the full taxonomy.",
    checklist: [
      "Identity (+I/-I): For each sortal type, what is the identity criterion? Is it consistent down the hierarchy?",
      "Unity (+U/~U/-U): Can all instances form wholes? Any anti-unity types (e.g. 'pile of sand')?",
      "Rigidity inheritance: Run the full OntoClean constraint checker — rigid types cannot subsume anti-rigid.",
      "Dependence (+D/-D): Does any type's existence necessarily imply another type's existence?",
      "Sortal vs. Non-sortal: Are there types that should be non-sortal (no identity criteria possible)?",
      "Backbone taxonomy: Does the rigid-only backbone form a consistent tree?",
    ],
  },
];

type ReviewLevel = "semantic" | "onto-clean" | "full";
type ReviewFormat = "prompt" | "json";

export function cmdReview(args: string[]): void {
  if (args.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING",
      "user",
      "review requires a file path",
      { validArgs: ["<path>"] },
      "Usage: ontology review <path> [--level semantic|onto-clean|full] [--format prompt|json]",
    );
  }

  const filePath = args[0]!;
  let level: ReviewLevel = "full";
  let format: ReviewFormat = "prompt";

  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--level" && i + 1 < args.length) {
      const v = args[i + 1];
      if (v !== "semantic" && v !== "onto-clean" && v !== "full") {
        throw new MsmError(
          "PARAMETER_INVALID_VALUE", "user",
          `Unknown level: ${v}`,
          { level: v, valid: ["semantic", "onto-clean", "full"] },
        );
      }
      level = v;
      i++;
    } else if (args[i]!.startsWith("--level=")) {
      const v = args[i]!.slice("--level=".length);
      if (v !== "semantic" && v !== "onto-clean" && v !== "full") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown level: ${v}`);
      }
      level = v;
    } else if (args[i] === "--format" && i + 1 < args.length) {
      const v = args[i + 1];
      if (v !== "prompt" && v !== "json") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown format: ${v}`);
      }
      format = v;
      i++;
    } else if (args[i]!.startsWith("--format=")) {
      const v = args[i]!.slice("--format=".length);
      if (v !== "prompt" && v !== "json") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown format: ${v}`);
      }
      format = v;
    } else if (args[i]!.startsWith("-")) {
      throw new MsmError(
        "PARAMETER_INVALID_VALUE", "user",
        `Unknown flag: ${args[i]}`,
      );
    }
  }

  const { onto } = loadOntoFile(filePath);
  const merged = onto.imports && onto.imports.length > 0
    ? loadOntoFileWithImports(filePath)
    : onto;

  // Determine which dimensions to include
  let dimensions: ReviewDimension[];
  if (level === "semantic") {
    dimensions = REVIEW_DIMENSIONS.filter((d) =>
      parseInt(d.id.slice(1)) <= 6
    );
  } else if (level === "onto-clean") {
    dimensions = REVIEW_DIMENSIONS.filter((d) =>
      d.id === "D7" || d.id === "D8"
    );
  } else {
    dimensions = REVIEW_DIMENSIONS;
  }

  if (format === "json") {
    // Structured JSON format for programmatic consumption
    const types = merged.types || {};
    const relations = merged.relations || {};
    const axioms = merged.axioms || [];

    const out = {
      ontology: {
        name: onto.name || filePath,
        version: onto.version,
        imports: onto.imports || [],
        types: Object.entries(types).map(([n, t]) => ({
          name: n,
          description: t.description,
          // 🔴 分开暴露：`description` 是"主描述"（label 优先，向后兼容），
          //    这两个是**各自的原文** —— 合并成一个字段会让其中一句话被吃掉（2026-10-13 S142）。
          label: t.label,
          comment: t.comment,
          superTypes: t.superTypes,
          rigidity: t.rigidity,
          identity: t.identity,
          dependsOn: t.dependsOn,
          properties: t.properties,
        })),
        relations: Object.entries(relations).map(([n, r]) => ({ name: n, ...r })),
        axioms: axioms,
        // 个体（仅新增键，不改既有）；`instances` 见 `InstanceDef` 的判据注释
        instances: onto.instances || [],
      },
      reviewLevel: level,
      dimensions: dimensions.map((d) => ({ id: d.id, name: d.name, checklist: d.checklist })),
      instruction: "For each checklist item in each dimension, provide: {severity: 'P0'|'P1'|'P2'|'P3', finding: string, location: string, evidence: string, suggestion: string}",
    };
    emit(JSON.stringify(out, null, 2) + "\n");
    return;
  }

  // Markdown prompt format — designed to feed directly into an LLM subagent
  const types = merged.types || {};
  const relations = merged.relations || {};
  const axioms = merged.axioms || [];

  emit(`# Ontology Semantic Review\n`);
  emit(`**Ontology**: ${onto.name || filePath}\n`);
  if (onto.version) emit(`**Version**: ${onto.version}\n`);
  if (onto.imports && onto.imports.length > 0) {
    emit(`**Imports**: ${onto.imports.join(", ")}\n`);
  }
  emit(`**Review Level**: ${level}\n\n`);

  emit(`## Context: Ontology to Review\n\n`);

  // Types table
  emit(`### Types (${Object.keys(types).length})\n\n`);
  emit("| Type | SuperTypes | Rigidity | Identity | Properties |\n");
  emit("|------|-----------|----------|----------|------------|\n");
  for (const [name, td] of Object.entries(types)) {
    const st = (td.superTypes || []).join(", ") || "-";
    const rig = td.rigidity || "-";
    const idt = (td.identity || []).join(", ") || "-";
    const props = td.properties ? Object.keys(td.properties).join(", ") : "-";
    emit(`| ${name} | ${st} | ${rig} | ${idt} | ${props} |\n`);
  }

  // Relations table
  if (Object.keys(relations).length > 0) {
    emit(`\n### Relations\n\n`);
    emit("| Name | Domain | Range | Cardinality | Flags |\n");
    emit("|------|--------|-------|-------------|-------|\n");
    for (const [name, rd] of Object.entries(relations)) {
      const flags: string[] = [];
      if (rd.functional) flags.push("functional");
      if (rd.transitive) flags.push("transitive");
      if (rd.symmetric) flags.push("symmetric");
      emit(`| ${name} | ${rd.domain || "-"} | ${rd.range || "-"} | ${rd.cardinality || "-"} | ${flags.join(", ") || "-"} |\n`);
    }
  }

  // Axioms
  if (axioms.length > 0) {
    emit(`\n### Axioms (${axioms.length})\n\n`);
    for (const ax of axioms) {
      emit(`- \`${ax.rule}\` — ${ax.description || "(no description)"} [${ax.type || "rule"}]\n`);
    }
  }

  // Dependency graph (compact)
  emit(`\n### Type Hierarchy\n\n`);
  for (const [name, td] of Object.entries(types)) {
    if (td.superTypes && td.superTypes.length > 0) {
      emit(`- ${td.superTypes.join(", ")} → ${name}\n`);
    }
  }

  emit(`\n---\n\n`);

  // Review dimensions
  emit(`## Review Dimensions (${dimensions.length})\n\n`);
  emit(`Review this ontology systematically. For each dimension, examine every checklist item.\n`);
  emit(`Classify findings by severity:\n`);
  emit(`- **P0 (Critical)**: Would cause incorrect behavior, data corruption, or violates domain laws\n`);
  emit(`- **P1 (High)**: Makes the ontology misleading or unusable for its stated purpose\n`);
  emit(`- **P2 (Medium)**: Reduces quality, clarity, or reusability\n`);
  emit(`- **P3 (Low)**: Minor improvement or style concern\n\n`);

  for (const dim of dimensions) {
    emit(`### ${dim.id}: ${dim.name}\n\n`);
    emit(`${dim.description}\n\n`);
    emit("**Checklist**:\n\n");
    for (let ci = 0; ci < dim.checklist.length; ci++) {
      emit(`${ci + 1}. ${dim.checklist[ci]}\n`);
    }
    emit(`\n`);
  }

  emit(`---\n\n`);
  emit(`## Expected Output Format\n\n`);
  emit(`For each finding, produce a row in this format:\n\n`);
  emit("| Dimension | Severity | Type/Relation/Axiom | Finding | Evidence | Suggestion |\n");
  emit("|-----------|----------|---------------------|---------|----------|------------|\n\n");
  emit(`At the end, provide a summary section:\n`);
  emit("1. **Top 3 issues** — most critical findings that MUST be addressed\n");
  emit("2. **Ontology health assessment** — overall quality rating (A-F) with justification\n");
  emit("3. **Recommendations** — ordered list of concrete changes\n");
}

// ═══════════════════════════════════════════════════════════════════
// subcommand: compliance — axiom-skill compliance checklist
// ═══════════════════════════════════════════════════════════════════

interface ComplianceCheckItem {
  id: string;
  axiomIndex: number;
  axiomRule: string;
  axiomDescription: string;
  axiomType: string;
  pattern: string;
  severity: "P0" | "P1" | "P2";
  targets: string[];         // skill names, or ["*"] for all
  question: string;
  verification: string;      // what files to read, what to look for
}

export function cmdCompliance(args: string[]): void {
  if (args.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING", "user",
      "compliance requires a file path",
      { validArgs: ["<path>"] },
      "Usage: ontology compliance <path> [--skills <dir>] [--format prompt|json]",
    );
  }

  const filePath = args[0]!;
  let skillsDir = resolve(BASE, ".opencode", "skills");
  let format: "prompt" | "json" = "prompt";

  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--skills" && i + 1 < args.length) {
      skillsDir = resolve(BASE, args[i + 1]!);
      i++;
    } else if (args[i]!.startsWith("--skills=")) {
      skillsDir = resolve(BASE, args[i]!.slice("--skills=".length));
    } else if (args[i] === "--format" && i + 1 < args.length) {
      const v = args[i + 1];
      if (v !== "prompt" && v !== "json") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown format: ${v}`);
      }
      format = v;
      i++;
    } else if (args[i]!.startsWith("--format=")) {
      const v = args[i]!.slice("--format=".length);
      if (v !== "prompt" && v !== "json") {
        throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown format: ${v}`);
      }
      format = v;
    } else if (args[i]!.startsWith("-")) {
      throw new MsmError("PARAMETER_INVALID_VALUE", "user", `Unknown flag: ${args[i]}`);
    }
  }

  // Ensure skills dir exists (may be discovered and auto-populated)
  let skillNames: string[] = [];
  if (existsSync(skillsDir)) {
    skillNames = readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  }

  const { onto } = loadOntoFile(filePath);
  const merged = onto.imports && onto.imports.length > 0
    ? loadOntoFileWithImports(filePath)
    : onto;

  const axioms = merged.axioms || [];
  const types = merged.types || {};
  const relations = merged.relations || {};
  const typeNames = new Set(Object.keys(types));

  // Find the "Skill" type (could be named Skill or have subtypes that are skills)
  const skillTypeNames = new Set<string>();
  const skillSubtypeNames = new Set<string>();
  for (const [name, td] of Object.entries(types)) {
    if (name === "Skill" || name.endsWith("Skill")) {
      skillTypeNames.add(name);
      // Also find its subtypes
      for (const [sn, sd] of Object.entries(types)) {
        if (sd.superTypes?.includes(name)) {
          skillSubtypeNames.add(sn);
        }
      }
    }
  }
  if (skillTypeNames.size === 0) {
    // No explicit Skill type — treat all types as potential targets
    for (const name of typeNames) {
      skillTypeNames.add(name);
    }
  }

  const checks: ComplianceCheckItem[] = [];

  for (let ai = 0; ai < axioms.length; ai++) {
    const ax = axioms[ai]!;
    if (!ax.rule || ax.rule.trim() === "") continue;
    const ruleText = ax.rule;

    // Parse axiom AST
    const { tokens, errors: tokErrors } = tokenize(ax.rule);
    if (tokErrors.length > 0) continue;
    const parser = new AxiomParser(tokens);
    const result = parser.parse();
    if (!result.ast || parser.errors.length > 0) continue;

    // Collect references (with bound variable tracking)
    const refs = collectRefs(result.ast);

    // Extract all type references
    const axiomTypeRefs = refs.filter((r) => r.kind === "type").map((r) => r.name);
    const axiomPropRefs = refs.filter((r) => r.kind === "property").map((r) => r.name);

    // Determine which skills are affected
    let targets: string[] = [];
    let pattern = "unknown";

    // Check if this axiom targets the Skill type hierarchy
    const affectedSkillTypes = axiomTypeRefs.filter((t) => skillTypeNames.has(t) || skillSubtypeNames.has(t));

    if (affectedSkillTypes.length > 0) {
      // Universal: applies to all skills
      pattern = "universal-skill";
      if (skillNames.length > 0) {
        targets = [...skillNames];
      } else {
        targets = ["*"];
      }
    }

    // Check for specific skill dependencies (e.g., skillDependsOn(HomeResearch, HomeSearch))
    for (const ref of refs) {
      if (ref.kind === "unknown" && ref.name === "skillDependsOn") {
        // Find the funcCall in the AST to extract args
        function findDependsOnArgs(node: ExprNode | null): string[] {
          if (!node) return [];
          switch (node.kind) {
            case "funcCall":
              if (node.name === "skillDependsOn" && node.args.length >= 1) {
                return node.args.map((a) => a.kind === "propAccess" ? a.path.join(".") : "");
              }
              return node.args.flatMap(findDependsOnArgs);
            case "quantifier":
              return findDependsOnArgs(node.body);
            case "binaryOp":
              return [...findDependsOnArgs(node.left), ...findDependsOnArgs(node.right)];
            case "unaryOp":
              return findDependsOnArgs(node.operand);
            case "implication":
              return [...findDependsOnArgs(node.antecedent), ...findDependsOnArgs(node.consequent)];
            case "parens":
              return findDependsOnArgs(node.expr);
            default:
              return [];
          }
        }
        /**
         * 只为每条依赖子句取**第一参数**（= 声明义务承担方）。
         *
         * 2026-09-14 S188 修（缺陷④）：旧实现把 `skillDependsOn(A, B)` 的两端都收进 targets，
         * 于是按生成指引逐 target 审会得到一半**方向错误的伪 Fail**（如"home-memory 未声明
         * 依赖 `roleX-memory`"——B 端根本不欠任何声明）。同时修缺陷⑤：合取式
         * （`dependsOn(X,A) and dependsOn(X,B)`）里 X 出现两次，旧实现不去重。
         */
        function findDependsOnDeclarers(node: ExprNode | null): string[] {
          if (!node) return [];
          switch (node.kind) {
            case "funcCall":
              if (node.name === "skillDependsOn" && node.args.length >= 1) {
                const a = node.args[0]!;
                return [a.kind === "propAccess" ? a.path.join(".") : ""];
              }
              return node.args.flatMap(findDependsOnDeclarers);
            case "quantifier":
              return findDependsOnDeclarers(node.body);
            case "binaryOp":
              return [...findDependsOnDeclarers(node.left), ...findDependsOnDeclarers(node.right)];
            case "unaryOp":
              return findDependsOnDeclarers(node.operand);
            case "implication":
              return [...findDependsOnDeclarers(node.antecedent), ...findDependsOnDeclarers(node.consequent)];
            case "parens":
              return findDependsOnDeclarers(node.expr);
            default:
              return [];
          }
        }
        const depArgs = findDependsOnDeclarers(result.ast);
        /**
         * 2026-09-14 S188 修（缺陷③）：旧实现用 `pascalToKebab(a) === s` 做**过滤**，
         * 却输出 `a`（原 PascalCase 类名），导致生成的 verification 路径
         * `.opencode/skills/HomeMemory/SKILL.md` **根本不存在**。此处输出**匹配到的目录名**。
         */
        const renameMap = new Map<string, string>();
        for (const s of skillNames) renameMap.set(pascalToKebab(s), s);
        const depTarget = Array.from(new Set(
          depArgs
            .filter((a) => !!a)
            .map((a) => (skillNames.includes(a) ? a : renameMap.get(pascalToKebab(a))))
            .filter((s): s is string => !!s),
        ));
        if (depTarget.length > 0) {
          pattern = "specific-dependency";
          targets = depTarget;
        }
        break;
      }
    }

    /**
     * 2026-09-14 S188 修（缺陷②）：**全称量词曾被静默降级为单目标**。
     *
     * 根因（两处合谋）：① 依赖检测的 `targets = depTarget` 是**整体覆盖**；
     * ② `HomeSerenity` 恰因 `pascalToKebab("HomeSerenity") === "home-serenity"` 命中映射。
     * ⇒ `forall s in Skill: s.skillName != 'home-serenity' implies skillDependsOn(s, HomeSerenity)`
     * 被压缩成 targets=["home-serenity"]（**只检查根 skill 自己**）⇒ 该检查项必然误判 Pass。
     * C029 正是靠此路径发现的「2 个 skill 未声明根依赖」——按生成结果走则永远看不到。
     *
     * 判据修正（第一版修错了分支，实测纠正）：不能按 `pattern` 判定——该公理的 pattern 是
     * `constraint`（依赖检测只在 `depTarget.length > 0` 时才改成 specific-dependency）。
     * 正确的判据是**规则文本本身含 `forall ? in Skill`**：此时 targets 必须覆盖全部 skill。
     */
    const forallOverSkill = /forall\s+\w+\s+in\s+Skill\b/.test(ruleText);
    if (forallOverSkill && skillNames.length > 0) {
      // 量词公理：断言对**每个** skill 成立 → targets = 全部 skill
      targets = [...skillNames];
    }
    // 去重（合取式/重复公理都可能造成重复元素）
    targets = Array.from(new Set(targets));

    // Check for precedes/load-order patterns
    if (ruleText.includes("skillPrecedes") || ruleText.includes("precedes")) {
      pattern = "precedence";
    }

    // ── 主体判定：公理讲的是"skill 本身"还是"注册表自身"？ ──
    // 2026-09-14 S188 修（缺陷②）：注册表级公理（如"本文件不得枚举 MSM 清单"）过去被
    // 压成 35 行"读 SKILL.md 判约束"——**原理上不可判定**（读 35 遍 SKILL.md 也答不出
    // 注册表自己抄没抄工具名）。此处给它们正确的主体与取证方式。
    const mentionsThisFile = /\bthisFile\b/.test(ruleText) || /本(文件|注册表)/.test(ax.description || "");
    const mentionsMsmInventory = /MSMInventory|MSM 清单|mech-registry/.test(ruleText + (ax.description || "")) ||
      /forall\s+\w+\s+in\s+MSM\b/.test(ruleText);

    // Determine which files to check
    let verification = "";
    let question = "";

    if (mentionsThisFile || mentionsMsmInventory) {
      const subject = mentionsMsmInventory
        ? `MSM 注册表（.opencode/skills/${TOP_SKILL}/references/mech-registry.json）`
        : "本注册表文件自身";
      pattern = "self-check";
      targets = [subject];
      question = `Does ${subject} satisfy this axiom?`;
      verification = `Read ${subject}，核对该约束（**不是**读 skill 文档）`;
    } else if (ax.type === "structural" || ruleText.includes("Skill.hasSkillMd") || ruleText.includes("SKILL.md")) {
      pattern = "structural-hasSkillMd";
      if (targets.length === 0 || targets[0] === "*") targets = skillNames.length > 0 ? [...skillNames] : ["*"];
      question = `Does this skill have a SKILL.md file?`;
      verification = `Check if .opencode/skills/{skill}/SKILL.md exists`;
    } else if (ax.type === "dependency" || pattern === "specific-dependency") {
      question = `Is this dependency declared in the skill's SKILL.md?`;
      verification = `Read .opencode/skills/{skill}/SKILL.md, check \"相关技能\" / \"Related Skills\" section for the required dependency`;
    } else if (ax.type === "cce" || ax.type === "eap") {
      question = `Does this skill's implementation satisfy the CCE/EAP constraint?`;
      verification = `Read .opencode/skills/{skill}/SKILL.md and references/, evaluate against the axiom`;
      pattern = pattern === "unknown" ? ax.type : pattern;
    } else if (ax.type === "constraint" || ax.type === "domain") {
      question = `Does this skill satisfy the constraint?`;
      verification = `Read .opencode/skills/{skill}/SKILL.md and check constraint compliance`;
    } else if (pattern === "universal-skill") {
      question = `Does this skill satisfy the axiom?`;
      verification = `Read .opencode/skills/{skill}/SKILL.md, evaluate compliance`;
    } else {
      question = `Is this axiom satisfied?`;
      verification = `Read relevant skill files and evaluate`;
    }

    // Determine severity
    let severity: "P0" | "P1" | "P2" = "P1";
    if (ax.type === "structural") severity = "P0";
    else if (ax.type === "cce") severity = "P0";
    else if (ruleText.includes("Skill.hasSkillMd")) severity = "P0";
    else if (ruleText.includes("not exists")) severity = "P1";
    else if (ax.type === "eap") severity = "P2";

    if (targets.length === 0) {
      // Axiom doesn't directly reference skills — skip for compliance
      continue;
    }

    /**
     * 2026-09-14 S188 修（缺陷①）：检查 ID 由**位置派生**（`C{axiomIndex+1}`）改为
     * **规则文本稳定哈希**。
     *
     * 旧行为之害（实测）：axiom 集合是 `cce ← ccc ← serenity-skills` 三者合并，
     * 注册表一增删公理，**全体 ID 平移** —— v0.2.0（55 公理/33 检查）与 v0.3.0（53/29）
     * 之间，同一字母数字指向不同公理；历史报告引用的 C055 在现行清单中已不存在。
     * 任何「关闭 C0xx」式的跨会话交接都会失准。
     *
     * 新 ID = `C-` + 规则文本 sha256 前 6 位十六进制：与公理内容绑定，与顺序无关；
     * 同一规则在任意版本生成同一 ID，跨报告可比。旧的**序号**另存为 `axiomIndex` 字段
     * （仅供排序/展示，不用于引用）。
     */
    const idHash = createHash("sha256")
      // 只用**规范化后的规则文本**：ID 是"这条公理"的身份，不是"这次生成"的序号。
      // 同一规则在 ccc 基础层与 serenity 注册表层各写一遍时 → 同名 ID（冗余被显式暴露，
      // 而非靠描述差异掩盖）；注册表增删其他公理则完全不影响本 ID。
      .update(ax.rule.trim().replace(/\s+/g, " "))
      .digest("hex")
      .slice(0, 6);

    checks.push({
      id: `C-${idHash}`,
      axiomIndex: ai,
      axiomRule: ax.rule,
      axiomDescription: ax.description || "(no description)",
      axiomType: ax.type || "rule",
      pattern,
      severity,
      targets,
      question,
      verification,
    });
  }

  /**
   * 2026-09-14 S188 修（缺陷①收尾）：按**规范化规则**去重。
   *
   * 为什么要去重而不是保留重复项：ID 现在绑定规则文本，重复公理会产生**同名 ID 的两条
   * 检查**——对下游审计是毒药（同一 ID 两条记录，无法引用）。去重后「一个 ID = 一条公理」，
   * 冗余则通过 stderr 显式报告，交给注册表维护者决定是否清理（不静默吞掉）。
   */
  const byRule = new Map<string, ComplianceCheckItem>();
  const dupReports: string[] = [];
  for (const c of checks) {
    const key = c.axiomRule.trim().replace(/\s+/g, " ");
    const prev = byRule.get(key);
    if (prev) {
      dupReports.push(`  ${c.id}  重复公理：${c.axiomRule}`);
      // 合并 targets（取并集），避免因去重丢掉覆盖面
      prev.targets = Array.from(new Set([...prev.targets, ...c.targets]));
      continue;
    }
    byRule.set(key, c);
  }
  const dedupedChecks = Array.from(byRule.values());
  if (dupReports.length > 0) {
    emitErr(
      `[compliance] 警告：注册表内存在 ${dupReports.length} 条重复公理（同一规则写了多遍）。\n` +
        `已按规则合并为单一检查项；建议清理注册表以消除冗余：\n` +
        dupReports.join("\n") +
        "\n",
    );
  }
  checks.length = 0;
  checks.push(...dedupedChecks);

  if (format === "json") {
    const output = {
      ontology: merged.name || filePath,
      skills_dir: skillsDir,
      skill_count: skillNames.length,
      axiom_count: axioms.length,
      check_count: checks.length,
      checks: checks.map((c) => ({
        ...c,
        targets: c.targets.filter((t) => t !== "*"),
      })),
    };
    emit(JSON.stringify(output, null, 2) + "\n");
    return;
  }

  // Markdown prompt format
  emit(`# Compliance Checklist — ${merged.name || filePath}\n\n`);
  emit(`**Generated by ontology-engineering compliance**\n\n`);
  emit(`- Skills directory: \`${skillsDir}\`\n`);
  emit(`- Skills found: ${skillNames.length}\n`);
  emit(`- Axioms analyzed: ${axioms.length}\n`);
  emit(`- Compliance checks generated: ${checks.length}\n\n`);
  emit(`---\n\n`);

  emit(`## Instructions for Subagent\n\n`);
  emit(`You are auditing skill implementations against an ontology. For each check item:\n\n`);
  emit(`1. **Read the relevant files** as specified in the verification column\n`);
  emit(`2. **Determine pass/fail** based on evidence from the files\n`);
  emit(`3. **Report** in table format: Check ID | Skill | Pass/Fail | Evidence | Notes\n\n`);
  emit(`---\n\n`);

  emit(`## Checks\n\n`);

  // Group checks by target for readability
  const byTarget = new Map<string, ComplianceCheckItem[]>();
  for (const c of checks) {
    for (const t of c.targets) {
      const key = t === "*" ? "ALL" : t;
      if (!byTarget.has(key)) byTarget.set(key, []);
      byTarget.get(key)!.push(c);
    }
  }

  for (const [target, items] of byTarget.entries()) {
    emit(`### ${target === "ALL" ? "All Skills" : target}\n\n`);
    emit("| ID | Severity | Pattern | Axiom | What to Verify |\n");
    emit("|----|----------|---------|-------|----------------|\n");
    for (const item of items) {
      const axShort = item.axiomDescription.length > 60
        ? item.axiomDescription.slice(0, 57) + "..."
        : item.axiomDescription;
      const verifyShort = item.verification.length > 80
        ? item.verification.slice(0, 77) + "..."
        : item.verification;
      emit(`| ${item.id} | **${item.severity}** | ${item.pattern} | ${axShort} | ${verifyShort} |\n`);
    }
    emit("\n");

    // Detailed verification instructions per item
    for (const item of items) {
      emit(`<details>\n<summary>**${item.id}** — ${item.axiomDescription}</summary>\n\n`);
      emit(`- **Axiom:** \`${item.axiomRule}\`\n`);
      emit(`- **Type:** ${item.axiomType}\n`);
      emit(`- **Severity:** ${item.severity}\n`);
      emit(`- **Target skills:** ${item.targets.join(", ")}\n\n`);
      emit(`**Verification:** ${item.verification}\n\n`);
      if (item.targets.length === 1 && item.targets[0] !== "*") {
        const vPath = item.verification.replace(/\{skill\}/g, item.targets[0]!);
        emit(`**File path:** \`${vPath}\`\n\n`);
      }
      emit(`</details>\n\n`);
    }
  }

  emit(`---\n\n`);
  emit(`## Summary\n\n`);
  emit(`- **P0 (blocking):** ${checks.filter((c) => c.severity === "P0").length} checks\n`);
  emit(`- **P1 (important):** ${checks.filter((c) => c.severity === "P1").length} checks\n`);
  emit(`- **P2 (nice-to-have):** ${checks.filter((c) => c.severity === "P2").length} checks\n`);
}
