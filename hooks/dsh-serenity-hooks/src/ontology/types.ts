/**
 * types.ts — 本体定义模型（`OntologyDefinition` 及其组成部分）；纯类型面，无运行时代码。
 */

export interface PropertyDef {
  type: string;
  cardinality?: string;
  values?: string[];
}

export interface TypeDef {
  description?: string;
  // 🔴 `label` 与 `comment` 是**两个字段**（2026-10-13 S142）：
  //    原实现把 `rdfs:label` 与 `rdfs:comment` 都写进同一个 `description`（后者覆盖前者），
  //    ⇒ 同一份文件里**一句话被另一句吃掉**，且**没有任何门会报警**（`check --level strict` 全绿）。
  //    `description` 保留为"主描述"（label 优先）⇒ **既有消费点一个都不用改**。
  label?: string;
  comment?: string;
  superTypes?: string[];
  rigidity?: "rigid" | "anti-rigid" | "semi-rigid";
  identity?: string[];
  dependsOn?: string[];
  properties?: Record<string, PropertyDef>;
  axioms?: string[];
}

export interface RelationDef {
  // 关系此前**完全不收** label/comment（连合并都没有）⇒ 图上关系只剩本地名。
  label?: string;
  comment?: string;
  domain?: string;
  range?: string;
  cardinality?: string;
  functional?: boolean;
  transitive?: boolean;
  symmetric?: boolean;
  asymmetric?: boolean;
  reflexive?: boolean;
  irreflexive?: boolean;
}

export interface AxiomDef {
  description?: string;
  /** `rdfs:label`（与 `description` 分开存；description 仍以 `sr:description` 优先） */
  label?: string;
  /** `rdfs:comment` */
  comment?: string;
  rule: string;
  type?: string;
}

export interface OntologyDefinition {
  name?: string;
  version?: string;
  imports?: string[];
  types?: Record<string, TypeDef>;
  relations?: Record<string, RelationDef>;
  axioms?: AxiomDef[];
  /** 个体（`a <本文件已声明的类>`）。图要画它们，故收进模型（2026-10-13 S142）。 */
  instances?: InstanceDef[];
}

/**
 * 一个个体：`:trapFalseGreen a :KnownTrap ; sr:trapName "…"`。
 *
 * 🔴 **判据刻意是"`a` 指向的类是【本文件已声明的类】**"，不是"任何非 owl:* 的东西" ——
 *    后者会把 `rdfs:domain :A`、`sr:imports`、甚至**外部实体**全误认成个体
 *    （viz 侧实测：`dsh-serenity-plugin-development/skill.ttl` 有 13 个真个体，
 *    而宽松判据会捞回一堆假货）。
 *
 * 标签取用顺序（`label` 一个字段，兼容既有 `description`）：
 * `rdfs:label` → `sr:trapName` / `sr:name` → **第一条字面量谓语**（如 `sr:signature`）。
 * 最后那条是 2026-10-13 加的：实测 `:KnownTrap` 的 7 个个体**既无 `rdfs:label` 也无 `sr:name`**，
 * 只有 `sr:trapName`／`sr:signature` ⇒ 不兜底的话图上 7 个方块全是裸 id。
 */
export interface InstanceDef {
  id: string;
  ofClass: string;
  label?: string;
}
