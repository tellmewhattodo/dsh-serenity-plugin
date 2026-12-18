import { defineConfig } from 'vitest/config';

// hooks 子项目本地 vitest 配置——coverage 度量用（dsh-develop coverage 从本目录运行）。
// 普通 test 仍从仓库根运行（根 vitest.config.ts include 覆盖根 tests/ + hooks tests + scripts tests）。
// 本配置独立存在是因为 coverage-v8 装在 hooks 自身 node_modules（根 node_modules 无）——
// 根 vitest 解析不到 provider；coverage 目标 = hooks src（node 侧主产物），从 hooks 目录跑最直接。
//
// 🔴 **两个配置的扫描域不同，两个读数因此天然不等**（2026-11-04 M2 实测，登记以防误判）：
//   · `dsh-develop test`（根配置）  ⇒ 206 files / 3276 tests（**含 `scripts/` 的 2 文件 18 条**）
//   · `dsh-develop coverage`（本配置）⇒ 204 files / 3258 tests（只扫 hooks/tests）
//   ⇒ 差 **18 条、少 2 个文件**。谁看到这两个数不一样，**先想到扫描域，别想到"漏测"**。
//   ⚠️ 判据：本配置的 include 是 `tests/**`，只覆盖 hooks 自己的测试；`scripts/` 的测试
//     （`dsh-develop.test.ts`、`session-repair.test.ts`）**不进 coverage** —— 它们测的是开发工具，
//     不是 `src/` 的覆盖率对象，故这是**刻意的**，不是遗漏。
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // 🔴 2026-11-16：钉死缓存目录。默认按 cwd 上级链解析，而 `dsh-develop coverage`
    //    从本目录（hooks）跑 ⇒ 缓存曾落到 **CCC 的 `.opencode/skills/node_modules/.vite`**，
    //    被本体公理当成一个缺 SKILL.md 的 skill ⇒ 合规用例红。
    //    症状与真因完全不像（同族 D252：读数器在跑，读的不是那个量），故在此显式固定。
    cacheDir: 'node_modules/.vite',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.ts'],
      exclude: [
        'src/index.ts',
        'src/kernel/invariant.ts',
        'src/kernel/constants.ts',
        'src/kernel/json.ts',
        'src/client/**',
        'src/**/*.d.ts',
      ],
      // ── 阈值：**分档**（2026-12-11，owner 授权「尽可能高程度的工程化」）──────────────
      //
      // ## 为什么改（实测底数，⛔ 不是感觉）
      // 旧值 `statements 60 / branches 55 / functions 55 / lines 60`，而实测
      // **statements 91.02 / branches 85.99 / functions 90.5** ⇒ 阈值比实际低 **31 个点**。
      // **一个比实际低 31 个点的门禁等于没有门禁**：掉 30 个点都不会红。
      //
      // ## 为什么不能简单拉高全局（这是我本来想做、被数据推翻的那版）
      // 159 个文件的分布不是"大家都 90+"，而是一条**双峰**：
      //   · 中位数 lines **98.15** / 90 分位 **100**（绝大多数模块几乎全覆盖）
      //   · 但 `src/browser/**` 22 个文件实测只有 **74.18 / 80.33 / 64.14**
      //   · 且 `src/tools/browser-slot/index.ts` **35.66**（⚠️ 它不在 `src/browser/` 下）
      // ⇒ 单一全局阈值只能迁就尾巴（定在 35 附近）⇒ 对那 90% 毫无约束。**这正是旧门禁失效的机制。**
      //
      // ## 分档怎么分（数字全部来自 `coverage/coverage-final.json` 的实测，不是拍的）
      // vitest 1.6.1 的真实语义（`dist/coverage.js:102`）：**glob 命中的文件会从全局域剔除**，
      // 各档独立核验汇总值。⇒ 下面每一档的余量都算过：
      //   · browser 档  实测 74.18/74.18/80.33/64.14 ⇒ 阈值 60/60/65/45（余量 +14/+14/+15/+19）
      //   · 全局档（136 文件去掉 browser 与 cro 入口）实测 ≈94.1/94.1/86.7/95.2
      //     ⇒ 阈值 90/90/80/85（余量 ≈+4.1/+4.1/+6.7/+10.2）
      //
      // ## 🔴 `src/tools/browser-slot/**` 的 branches 由 70 下调为 35（2026-12-18）
      // v1.162 把 `runBrowserAction`（30 个 action 的派发 switch，原先在独立 `browser_slot`
      // 工具体里）整体搬进这个文件 ⇒ 分支从 3 条变 152 条，原 70% 是给 3 分支的壳定的，
      // 已经不描述这个文件。实测 55/152 = 36.18%：无 Chrome 的单测只能走到参数校验分支，
      // 成功路径必须 mock `browser/service.js` 才能覆盖（真实链路在 `browser-slot-LIVE.test.ts`，默认 skip）。
      // ⇒ 下调为 35（余量 1.18 点，仍能抓住新增未覆盖分支）；如实登记为**阈值下调**，
      // 要抬回去须补 action 级 mock 测试，不是调数字。
      //
      // ## 🔴 `src/cro/rule-entry.ts` 为什么单列成 0
      // 它是**子进程入口**（`process.exit` ＋ 读 stdin）。单测里 import 它会立刻执行 `main()`，
      // 因此**测试永远看不见它的覆盖率** —— 不是"没测"，是**测不到**（同一问题的子进程端到端在
      // `cro.test.ts` 里用真 spawn 验过）。把它留在全局档里就等于让一个 0% 的文件
      // 拖低全部 136 个文件的平均，那是**读数污染**，不是质量信号。
      // ⚠️ 诚实边界：这意味着**它没有行级判据**。要补只能靠子进程端到端（已有 1 条），
      //    ⛔ 不能靠"提高阈值"补 —— 阈值管不到测不到的东西。
      thresholds: {
        statements: 90,
        branches: 80,
        functions: 85,
        lines: 90,
        'src/browser/**': {
          statements: 60,
          branches: 65,
          functions: 45,
          lines: 60,
        },
        'src/tools/browser-slot/**': {
          statements: 30,
          branches: 35,
          functions: 15,
          lines: 30,
        },
        'src/cro/rule-entry.ts': {
          statements: 0,
          branches: 0,
          functions: 0,
          lines: 0,
        },
      },
    },
  },
});
