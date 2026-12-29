/**
 * engine.ts — Ontology Definition, Validation & Semantic Review（ACC 侧引擎）
 *
 * 来源：宁静号 CCC 的 MSM `ontology-engineering`
 *   （原 `.opencode/skills/home-ontology/scripts/ontology-engineering.ts`；
 *    2026-10-11 owner 裁「搬到 ACC」）。
 *   搬迁方式 = **复制 ＋ 机械改写**，不是重写 —— 判据群（M1–M10／L1–L5／D1–D8／V1–V4）与
 *   全部输出文案**逐字保留**，只在"如何被调用/如何吐字"这一层做了三处改写（见下）。
 *
 * 本文件是**纯引擎**的入口：只用 node 内建模块，不依赖宿主与 CCC。三段分工：
 *   · 引擎（本文件及同目录模块）＝ 解析与检查；
 *   · 工具壳 `src/tools/ontology-eng.ts` ＝ 参数、路径守卫、把结果翻成回执；
 *   · 方法手册 `src/tools/ontology.ts`（praxis 第四段）＝ 人/模型读的方法论。
 *
 * 本文件现只留入口：`runOntologyCli`（全局态保存/恢复）＋ `dispatch` ＋ 对外再导出。
 * 拆出的同目录模块（2026-12-29 按 §2 九块机械搬运，判据与文案一字未改）：
 *   state.ts 共享可变全局（OUT/ERR/SR/TOP_SKILL/ROOT/BASE）· types.ts 本体定义模型 ·
 *   turtle.ts Turtle 词法/解析/映射/发出 · axioms.ts 公理表达式解析与引用收集 ·
 *   validate.ts MsmError/加载合并/validateOnto · commands.ts 六个子命令实现。
 *
 * 🔴 搬迁改写清单（相对原 MSM 脚本，行为差异仅此三处）：
 *   ① **输出不再直写 `process.stdout`** ⇒ 经 `emit()`／`emitErr()` 汇聚。宿主是**长驻进程**，
 *      工具调用必须**返回文本**（且不能污染服务器自己的 stdout）。
 *   ② **`main()` ＋ `process.argv` 守卫 ⇒ 导出 `runOntologyCli(argv, opts)`**：**不再 `process.exit`**，
 *      退出码（0/1/2/4）改为**返回值**，由工具壳翻译成可读回执。
 *   ③ **运行时工作目录由调用方给**（`opts.cwd` = CCC 根）：引擎多处按相对路径解析
 *      `.opencode/skills` ⇒ 改用**显式基准目录 `BASE`**（一律 `resolve(BASE, …)`），
 *      **不用 `process.chdir`** —— chdir 在 **worker 线程里不被支持**
 *      （`ERR_WORKER_UNSUPPORTED_OPERATION`；vitest 就用 worker 跑），且长驻进程
 *      改全局 cwd 是隐患。`BASE` 只在本进程内、由 `runOntologyCli` 的 try/finally
 *      保存与恢复；`resolve(BASE, x)` 对**绝对路径天然无害**（原样返回）⇒ 生产路径
 *      （工具壳传绝对路径进来）行为不变。
 *
 * subcommands（与原脚本逐一对应）：
 *   init       <path> [--template minimal|full]       写一份 Turtle 模板
 *   check      <path> [--level normal|strict]         M1–M10 结构检查（strict 另出 L1–L5 提示）
 *   explain    <path>                                 自然语言摘要
 *   verify     <path> [--level operational|continuity|full]  V1–V4 运行时合规
 *   review     <path> [--level semantic|onto-clean|full] [--format prompt|json]  语义审查提示词
 *   compliance <path> [--skills <dir>] [--format prompt|json]  公理↔skill 合规清单
 *
 * 退出码：0 成功 ／ 1 user（参数或校验失败）／ 2 system（文件缺失／解析失败）／ 4 internal
 * 错误码：PARAMETER_MISSING ／ PARAMETER_INVALID_VALUE ／ ONTO_FILE_NOT_FOUND ／ ONTO_PARSE_ERROR
 *        ／ ONTO_AXIOM_PARSE_ERROR ／ ONTO_VALIDATION_FAILED ／ INTERNAL_UNHANDLED_STATE
 */

import { OUT, ERR, ROOT, TOP_SKILL, SR, BASE, setOut, setErr, setRoot, setTopSkill, setSR, setBase } from "./state.js";
import { MsmError, emitError, validateOnto, loadOntoFile, loadOntoFileWithImports, type CheckIssue } from "./validate.js";
import { cmdInit, cmdCheck, cmdExplain, cmdVerify, cmdReview, cmdCompliance } from "./commands.js";
import { tokenizeTurtle, parseTurtle, turtleToOnto } from "./turtle.js";
import type { ExprNode } from "./axioms.js";
import type { OntologyDefinition, TypeDef, RelationDef, AxiomDef, InstanceDef, PropertyDef } from "./types.js";

// ═══════════════════════════════════════════════════════════════════
// Protocol flag rejection
// ═══════════════════════════════════════════════════════════════════

function rejectProtocolFlags(args: string[]): void {
  for (const arg of args) {
    if (arg === "--json" || arg === "--help" || arg === "-h" || arg === "--log") {
      throw new MsmError(
        "PARAMETER_INVALID_VALUE",
        "user",
        `Business MSM does not accept protocol flag: ${arg}`,
        { arg, validSubcommands: ["init", "check", "explain", "verify", "review", "compliance"] },
        "Use the `ontology` tool (see its description for flags) — e.g. ontology(command=\"check\", path=…)",
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════════
// Main router —— 改写 ②：导出 runner（退出码作为返回值，绝不 process.exit）
// ═══════════════════════════════════════════════════════════════════

const VALID_SUBCOMMANDS = ["init", "check", "explain", "verify", "review", "compliance"];

function dispatch(argv: string[]): number {
  if (argv.length === 0) {
    throw new MsmError(
      "PARAMETER_MISSING",
      "user",
      "Missing subcommand",
      { validSubcommands: VALID_SUBCOMMANDS },
      "Usage: ontology <init|check|explain|verify|review|compliance> [args...]",
    );
  }

  rejectProtocolFlags(argv);

  const subcommand = argv[0];
  const subArgs = argv.slice(1);

  switch (subcommand) {
    case "init":
      cmdInit(subArgs);
      return 0;

    case "check":
      cmdCheck(subArgs);
      return 0;

    case "explain":
      cmdExplain(subArgs);
      return 0;

    case "verify":
      cmdVerify(subArgs);
      return 0;

    case "review":
      cmdReview(subArgs);
      return 0;

    case "compliance":
      cmdCompliance(subArgs);
      return 0;

    default:
      throw new MsmError(
        "PARAMETER_INVALID_VALUE",
        "user",
        `Unknown subcommand: ${subcommand}`,
        { subcommand, validSubcommands: VALID_SUBCOMMANDS },
        "Usage: ontology <init|check|explain|verify|review|compliance> [args...]",
      );
  }
}

export interface OntologyRunOptions {
  /** 运行时工作目录（= CCC 根）：引擎多处按相对路径解析 `.opencode/skills` 等。
   *  ⇒ 落到**解析基准 `BASE`**（改写 ③）；**不做 `process.chdir`**（worker 线程不支持）。 */
  cwd?: string
  /** 顶层 skill 名（缺省 `home-serenity`）：容器级资产（根标记／MSM 注册表／合规扫描）按它定位 */
  topSkill?: string
  /** `sr:` 命名空间（缺省 `http://home-serenity/ontology#`） */
  namespace?: string
}

export interface OntologyRunResult {
  /** 退出码：0 成功 ／ 1 user ／ 2 system ／ 4 internal */
  code: number
  stdout: string
  stderr: string
}

/**
 * runOntologyCli —— 同步跑一次引擎调用，**返回**输出与退出码（不打印、不退出）。
 *
 * 调用方（工具壳 `src/tools/ontology-eng.ts`）负责：路径守卫（必须落在 CCC 内）、
 * 以及把 `code !== 0` 翻成响亮的回执（引擎的 stderr 文案**逐字保留**，不重写）。
 */
export function runOntologyCli(argv: string[], opts: OntologyRunOptions = {}): OntologyRunResult {
  let out = "";
  let err = "";
  const prevOut = OUT;
  const prevErr = ERR;
  const prevRoot = ROOT;
  const prevTopSkill = TOP_SKILL;
  const prevSr = SR;
  const prevBase = BASE;
  setOut({ write: (s) => { out += s } });
  setErr({ write: (s) => { err += s } });
  let code = 0;
  try {
    if (opts.cwd !== undefined) {
      setRoot(opts.cwd);
      setBase(opts.cwd); // 显式基准目录 —— **不用 process.chdir**（worker 线程不支持），见改写 ③
    }
    if (opts.topSkill !== undefined) setTopSkill(opts.topSkill);
    if (opts.namespace !== undefined) setSR(opts.namespace);
    code = dispatch(argv);
  } catch (e) {
    if (e instanceof MsmError) {
      emitError(e);
      code = e.exitCode();
    } else {
      const ie = e instanceof Error ? e : new Error(String(e));
      const fallback = new MsmError(
        "INTERNAL_UNHANDLED_STATE",
        "internal",
        `Unhandled exception: ${ie.message}`,
        { stack: ie.stack },
        "Report this bug to the Agent",
        ie,
      );
      emitError(fallback);
      code = fallback.exitCode();
    }
  } finally {
    setBase(prevBase);
    setRoot(prevRoot);
    setTopSkill(prevTopSkill);
    setSR(prevSr);
    setOut(prevOut);
    setErr(prevErr);
  }
  return { code, stdout: out, stderr: err };
}

export { MsmError, validateOnto, tokenizeTurtle, parseTurtle, turtleToOnto, loadOntoFile, loadOntoFileWithImports, type OntologyDefinition, type CheckIssue, type ExprNode, type TypeDef, type RelationDef, type AxiomDef, type InstanceDef, type PropertyDef };
