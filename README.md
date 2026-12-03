# Playwright UI Mapper Skill

一个面向 Agent 的 Playwright UI 探索与测试生成 Skill。它把首次探索得到的页面知识沉淀为
YAML 页面地图，再基于独立的流程定义**确定性地编译**成 Playwright TypeScript 测试。
后续 Agent 优先复用这些资产，仅在页面发生漂移时定向重探、自动修复并重新验证。

## 解决的问题

- Agent 每次编写 UI 测试都重新探索页面，成本高且结果不一致。
- LLM 每次重写 spec，定位器、等待策略、断言风格都不稳定，且无法在 CI 中验证「spec 是否过期」。
- 页面增加、删除或重命名按钮后，旧 Locator 失效，只能人工重新探索。
- 自动修复测试时容易把产品回归错误地「修绿」。
- 登录状态、截图、Trace 和业务文件容易意外进入 Git。

本 Skill 将三种事实分开：

| 资产 | 回答的问题 | 归谁维护 |
|---|---|---|
| `page-map.yaml` | 页面现在是什么样，元素如何稳定定位 | 观察 + 人工确认语义 |
| `flow.yaml` | 产品流程应该做什么、成功标准是什么 | 人工声明意图 |
| `*.spec.ts` | 如何执行并验证该流程 | **生成器，禁止手改** |

## 执行管线

```text
declare    选择路由、safety、认证方式
   ↓
observe    语义清单草稿（role / label / testId / placeholder / text / href）
   ↓
map+flow   只为元素分配稳定 ID、写 intent 与期望结果
   ↓
generate   确定性编译为 spec.ts（generate --check 作为 CI 闸门）
   ↓
run        3 次执行 + 证据清单 + pass / warn / fail
   ↓
reconcile  observe → 匹配 → diff → 仅应用安全变更 → 重生成 → 重跑（≤3 轮）
```

**自动化边界**：凡是确定性的都交给工具；LLM 只保留两件事——声明意图、确认语义身份。

## 命令

从本仓库运行 `node scripts/cli.mjs <command>`，或 `npm link` 后使用 `ui-mapper`。
所有命令都接受 `--root <目标项目>`，默认当前目录。

| 命令 | 作用 | 需要浏览器 |
|---|---|---|
| `validate` | 校验 page map / flow / draft / drift report | 否 |
| `generate` | 由 flow 生成 spec；`--check` 校验过期，`--update-runtime` 刷新 vendored runtime | 否 |
| `run` | 执行 3 次、收集证据、给出判定；`--flows a,b`、`--affected`、`--shard n/m`、`--workers n`、`--trace <mode>` | 是 |
| `observe` | 从一个路由抓取语义清单草稿；`--flow <id>` 同时产出一份 flow 草稿 | 是 |
| `auth` | `login` / `check` / `clear` 登录态 | 是 |
| `diff` | 比较两份页面地图 | 否 |
| `reconcile` | 观察 → 比对 → 安全修复 → 重生成 → 重跑 | 是 |
| `coverage` | 汇总每个 flow 认领的 TC/IT/SEC/PERF 用例编号 | 否 |
| `affected` | 由改动的 page map / flow 反查受影响的 flow | 否 |
| `doctor` | 预检：node / Playwright / 资产 / 生成物 / runtime / 登录态 / BASE_URL / 孤儿 / 覆盖率 | 可选 |

环境变量：浏览器命令需要 `BASE_URL`；凭据变量由各 flow 的 `authentication` 块声明。

### 退出码

| 命令 | 0 | 1 | 2 |
|---|---|---|---|
| `validate` | 通过 | 校验失败 | — |
| `diff` | 无漂移 | 需要人工复核 | 存在可安全更新的结构变化 |
| `generate --check` | spec 已最新 | 过期 / 缺失 / 孤儿 / 校验失败 | — |
| `run` | pass 或 warn | fail | — |
| `reconcile` | healthy 或 repaired | needs-human | — |

`diff` 的 `2` 表示「可以自动更新」，不等于「已经更新」；`reconcile` 用 `0` 表示
「已修复且三次通过」，语义不同，不要混用。

## 断言与步骤参考

### 断言类型

| 类型 | 操作数 | 说明 |
|---|---|---|
| `visible` / `hidden` / `focused` | `target` | 元素状态 |
| `url` | `value`（+ `match`） | 页面地址 |
| `text` / `count` / `attribute` | `target` + `value` | 内容与属性 |
| `screenshot` | `name`（+ `target` / `fullPage` / `maxDiffPixels` / `maxDiffPixelRatio`） | 视觉基线，名字缺 `.png` 时自动补 |
| `a11y` | `impact` / `ignore` | 无障碍扫描，需在目标项目安装 `axe-core` |
| `performance` | `metric` + `max`（毫秒） | `ttfb` / `domContentLoaded` / `load` / `fcp` / `lcp` |
| `no-console-errors` / `no-page-errors` / `no-failed-requests` | — | 浏览器诊断，按步骤切片断言 |

视觉基线用 Playwright 的 `toHaveScreenshot`。首次运行会写入基线，之后需要
`--update-snapshots` 才能更新——这是 Playwright 的既有语义，不要用 `run --update-baseline`
代替（那个参数生成的是允许噪音白名单）。

### `raw` 步骤（逃生口）

当某个能力不值得在 YAML 里建模时，用 `action: raw` 内嵌一段 TypeScript：

```yaml
- id: upload
  page: workspace
  action: raw
  code: |
    await page.getByLabel("附件").setInputFiles("e2e/fixtures/report.csv");
  expect:
    - type: visible
      target: attachment-row
```

`raw` 只接受 `code`，不接受 `target` / `route` / `value`。生成器只负责缩进和放置，
不做任何改写——它跑在 `test.step` 里，`page` 和 `expect` 都在作用域内。

### `covers` 与 `matrix`

```yaml
covers: [TC-VER-001, TC-VER-002]   # 认领人工用例编号，供 coverage 汇总
matrix:                             # 数据驱动：每行生成一个 test()
  - { name: alpha, count: 1 }
  - { name: beta, count: 2 }
```

`{{name}}` 可出现在 `title` / `description` / `step.value` / `step.route` /
`step.code` / `assertion.value` / `assertion.name` 中。整串就是一个 token 时保留
原始类型（`value: "{{count}}"` 会得到数字）。未声明的 token 会被 `validate` 拒绝。

### 共享组件（`inherits`）

导航、弹窗、表格这类跨页面重复的元素，写在独立的 page map 里，其他页面声明继承：

```yaml
# e2e/page-maps/nav.page.yaml
page: { id: nav, route: /nav, safety: read-only }
elements:
  - id: nav-home
    intent: Shared home link
    locator: { strategy: role, role: link, name: Home, exact: true, unique: true }
    safety: read-only
    required: true
    requiredBy: [open-workspace]
```

```yaml
# e2e/page-maps/workspace.page.yaml
inherits: [nav]
elements: [ ... ]   # 本页自己的元素
```

- 查找元素时先看本页，再看继承链；**同一个 id 不允许在子页和父页同时声明**（`validate` 报错）。
- 支持多级继承；**环会被 `validate` 拒绝**（报 `inherits cycle: a -> b -> a`）。
- 一个 flow 里两个页面继承同一个组件时，同一元素只会被计一次，不会误报重复 id。

### 失败归因与 flaky

`run` 会给每条失败附一个 `category`：

| category | 含义 | 该看什么 |
|---|---|---|
| `selector-drift` | 选择器找不到 / 不唯一 | 先 `reconcile`，不要先怀疑产品 |
| `product-regression` | 断言值与预期不符 | 这才是 bug |
| `environment` | 网络错误、超时、页面关闭 | 重跑 |
| `asset` | 失败步骤在资产里找不到 | 资产被改坏了 |
| `unknown` | 无法归类 | 人工看 trace |

同一个标题在 3 次重复里既过又挂，会被单独记为 `flaky`，不计入干净失败。
归因是**建议**，不是过滤：任何失败都不会因为归类而被吞掉。

## 安装到 Agent Skills

将本仓库目录放入 Agent 能扫描 Skill 的位置，例如：

```text
.opencode/skills/playwright-ui-mapper/
~/.config/opencode/skills/playwright-ui-mapper/
~/.agents/skills/playwright-ui-mapper/
```

安装或更新后需要重启 Agent 客户端，使配置期加载的 Skill 生效。

浏览器命令（`observe` / `auth` / `run`）**复用目标项目的 Playwright**，Skill 自身
不依赖 `playwright` 包，因此不会把 Playwright 内置的 `playwright-cli` 等技能带进
`~/.config/opencode/skills`。目标项目需要：

```bash
npm install -D @playwright/test
npx playwright install chromium
```

Skill 仓库里的 `playwright` / `@playwright/test` 只用于它自己的集成测试，安装 Skill
时可以 `npm ci --omit=dev` 跳过。

## 目标项目结构

```text
e2e/
├── ui-mapper.json          # 可选，覆盖下表中的目录
├── page-maps/*.page.yaml
├── flows/*.flow.yaml
├── tests/*.spec.ts         # 生成
├── tests/*.auth.setup.ts   # form-env 时生成
├── support/ui-mapper-runtime.ts  # 首次生成时复制
├── reports/                # gitignore
├── evidence/               # gitignore
└── .auth/                  # gitignore
```

可通过 `e2e/ui-mapper.json` 覆盖：

```json
{
  "pageMapDir": "e2e/page-maps",
  "flowDir": "e2e/flows",
  "testDir": "e2e/tests",
  "supportDir": "e2e/support",
  "evidenceDir": "e2e/evidence",
  "authDir": "e2e/.auth"
}
```

## 漂移策略

**自动应用**（且修复后必须连续三次通过）：

- 新增未被流程引用的控件；删除未被引用的控件。
- 定位器 / landmark 变化，且匹配置信度 ≥ 0.8、没有任何 flow 断言依赖被改动的文案。
- safety 收窄。

**必须人工复核**：

- 流程依赖的元素被删除、新增必填字段、期望结果或 URL 变化。
- safety 扩大、`intent` 或 `requiredBy` 变化、匹配存在多个候选。
- 任何会删除、弱化或放宽断言的变化。

`drift-report.json` 会记录匹配证据与每个变更的 `impact`。当匹配存在多个候选时，
变更项额外带 `candidates`（最多 3 个：`elementId` / `confidence` / `evidence`）和一句
`suggestion`，直接说明「这个候选是谁、下一步该确认什么」，不必再回去翻观察快照。

详细规则见 [`references/drift-reconciliation.md`](references/drift-reconciliation.md)。

## 开发与校验

```bash
npm test              # 纯 Node 单测：渲染、匹配、生成、报告
npm run test:browser  # Chromium 集成测试：observe / auth / run / reconcile
npm run check:example # 示例资产生成的 spec 是否最新
npm run validate:examples
```

`examples/read-only-workspace/` 是一个完整的目标项目示例，其 `e2e/tests/` 由
`npm run generate:example` 生成，并由 CI 校验。

## 安全

- 仓库和 Skill 中不得出现被测站点地址、账号或密码。
- 认证信息从运行时环境变量或人工登录获得。
- 手工登录只用于首次探索；CI 应使用专用测试账号或受控的短期认证状态。
- 默认只读；写测试必须使用隔离数据，并在 `finally` 中清理和回读确认。
- evidence 目录默认忽略，但可能含有客户数据，仍需遵循保留策略。

## License

MIT
