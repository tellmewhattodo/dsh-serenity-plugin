/**
 * state.ts — 引擎的模块级共享上下文：输出汇聚 OUT/ERR 与解析基准 BASE、容器上下文 ROOT/TOP_SKILL/SR。
 *
 * 这六个可变全局是从 `engine.ts` 原样搬来的（**未**改成上下文对象——那是后续件）：
 * `runOntologyCli` 在 try/finally 里保存与恢复它们（⇒ 不可重入）。拆包后写入走本文件的 setter，
 * 读取走 ESM 活绑定，行为与原单文件逐字相同。
 */

// ── 输出汇聚（改写 ①）────────────────────────────────────────────────
export type Sink = { write(s: string): void };
export let OUT: Sink = { write: (s) => void process.stdout.write(s) };
export let ERR: Sink = { write: (s) => void process.stderr.write(s) };
export function setOut(s: Sink): void { OUT = s }
export function setErr(s: Sink): void { ERR = s }
export function emit(s: string): void { OUT.write(s) }
export function emitErr(s: string): void { ERR.write(s) }

/** `sr:` 命名空间 —— **容器约定**（宁静号及同源 CCC 用 `http://home-serenity/ontology#`）。
 *  可用 `runOntologyCli(argv, { namespace })` 覆盖；缺省与原 MSM 脚本**逐字相同**。 */
export let SR = "http://home-serenity/ontology#";

/** 顶层 skill 名 —— 引擎有三处按它定位容器级资产（根标记 / MSM 注册表 / 合规扫描）。
 *  可用 `runOntologyCli(argv, { topSkill })` 覆盖；缺省 = 宁静号的顶层 skill。 */
export let TOP_SKILL = "home-serenity";

/** 容器根（CCC root）—— 由调用方给定（改写 ③）。**ACC 侧必须给**：插件安装在宿主 profile 下，
 *  沿 `__dirname` 上溯只会走到安装路径，永远命不中 CCC 的 `.opencode/skills/...`。 */
export let ROOT: string | undefined = undefined;

/** 相对路径的解析基准 —— 由调用方给（= CCC 根，见改写 ③）。**不用 `process.chdir`**：
 *  chdir 在 worker 线程里不被支持（`ERR_WORKER_UNSUPPORTED_OPERATION`，vitest 就用 worker 跑），
 *  且在长驻进程里改全局 cwd 是隐患。缺省 = 进程启动时的工作目录。 */
export let BASE = process.cwd();

export function setSR(v: string): void { SR = v }
export function setTopSkill(v: string): void { TOP_SKILL = v }
export function setRoot(v: string | undefined): void { ROOT = v }
export function setBase(v: string): void { BASE = v }
