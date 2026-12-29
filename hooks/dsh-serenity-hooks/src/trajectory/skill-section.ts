/**
 * trajectory/skill-section.ts — 轨迹 skill 注入 section 的注册（从 seams/system-prompt.ts 下沉：
 * trajectory/session.ts 需要它，而 trajectory 不得 import seams；session.ts 的—宿主接入在 seam 侧，
 * 装配实现仍在 trajectory/skills.ts）。
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { readCognitiveTrajectorySkills } from '../kernel/ccc.js'
import { readLastBound } from './bound.js'
import {
  buildCognitiveTrajectorySkillsSection,
  hasCognitiveTrajectorySkillsDeclaration,
  COGNITIVE_TRAJECTORY_SKILLS_MAX_CHARS,
} from './skills.js'
import { recordSkillInjections } from '../kernel/usage.js'

/**
 * 轨迹 skill 注入 section（规格 `docs/cognitive-trajectory-skill-injection.md` §3，v1.34.1）。
 *
 * **声明来源（两条，并集）**：
 *   · **CCC 级**（v1.44.0，owner 令）= `.opencode/serenity.json` 的 `cognitiveTrajectory.skills`
 *     ——**本 CCC 的每条轨迹都带**（含 轨迹约束角色会话），是容器给的底座；
 *   · **轨迹级** = 该会话绑定的轨迹（`readLastBound(session).mdPath` = 它的 `SESSION.md`）
 *     顶部 frontmatter 的 `skills:`——这条轨迹额外的。
 *   合并规则与顺序见 `cognitive-trajectory-skills.mergeSkillNames`（CCC 级在前，同名去重）。
 *   正文 = 合并清单里各 skill 的 `SKILL.md` 全文（本模块只注册，装配在 `trajectory/skills.ts`）。
 *
 * 为什么是 **per-agent scoped section**（与 `registerEntrySkillSection` 同形）：注入必须
 * **绑定期间持续存在**（a2）——一次性注入会随对话压缩消失，而 section 每次装配重新求值。
 *
 * 为什么**门在注册时、内容在求值时**（R↓，两个失败模式各治一个）：
 *   · 注册门（**无绑定 / 两条来源皆无** ⇒ 不注册）：满足"零配置面不产生空 section、不产生噪声"；
 *   · 求值回调**每请求重读 `readLastBound` + 文件 + CCC 配置**：绑定切换 / 声明或配置被编辑后
 *     自动跟上（**动态注入，不缓存**），且绑定消失时返回 `''`
 *     （宿主 renderSections **丢弃空 section**，不残留噪声）。
 *
 * ⚠️ 路径取自绑定的 `mdPath`（权威记录），**不用** `resolveSessionCognitiveTrajectoryLabel` 的显示 label
 * 去拼路径——label 是模糊匹配的展示码，拼路径即模糊匹配当精确匹配用。
 *
 * @param agent 目标 agent（其 `session` 需有 `header.id` + `header.cwd`）
 * @param root 该 agent 的 CCC 根
 * @returns 是否**本次**完成注册（已注册过 / 门未过 → false）
 */
const cognitiveTrajectorySkillAgents = new Set<string>()

export function registerCognitiveTrajectorySkillSection(agent: Agent, root: string): boolean {
  const session = agent.session
  const key = (session as { id?: string }).id ?? 'global'
  if (cognitiveTrajectorySkillAgents.has(key)) return false
  const bound = readLastBound(session)
  if (!bound) return false
  // 门（v1.44.0 放宽）：**CCC 有声明 ∨ 该轨迹有声明** ⇒ 注册。
  // 轨迹级那条老规则不变（无绑定 / 两条来源皆无 ⇒ 不注册，不产生空 section、不产生噪声）。
  if (readCognitiveTrajectorySkills(root).length === 0 && !hasCognitiveTrajectorySkillsDeclaration(root, bound.mdPath)) return false
  try {
    agent.ctx.systemPrompt.section({
      name: 'serenity-trajectory-skills',
      // 排在入口身份块（-50）之后、部署 persona（0）之前：身份先立，工作供给（skill 全文）随后
      order: -45,
      text: () => {
        const current = readLastBound(session)
        if (!current) return ''
        // 🔴 动态注入（owner 令 2026-09-20：「注入是动态注入就行」）：CCC 配置与轨迹 frontmatter
        // **每请求重读**——改配置/改 frontmatter 都即时生效，无需重新 use、无需重启，故不缓存。
        return buildCognitiveTrajectorySkillsSection(
          root,
          current.mdPath,
          COGNITIVE_TRAJECTORY_SKILLS_MAX_CHARS,
          readCognitiveTrajectorySkills(root),
          // 🆕 用量统计（owner 令 2026-09-22）：记一笔 `skill.injections`（与 `skill.loads` 分字段）。
          // 🔴 纯观测 —— 回调**只在真的带上了非空 skill 清单**时被调用（见该函数内注释）。
          (names) => recordSkillInjections(root, names),
        )
      },
    })
    cognitiveTrajectorySkillAgents.add(key)
    return true
  } catch {
    return false
  }
}
