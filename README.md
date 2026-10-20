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
| `generate` | 由 flow 生成 spec；`--check` 校验是否过期 | 否 |
| `run` | 执行 3 次、收集证据、给出判定 | 是 |
| `observe` | 从一个路由抓取语义清单草稿 | 是 |
| `auth` | `login` / `check` / `clear` 登录态 | 是 |
| `diff` | 比较两份页面地图 | 否 |
| `reconcile` | 观察 → 比对 → 安全修复 → 重生成 → 重跑 | 是 |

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

`drift-report.json` 会记录匹配证据与每个变更的 `impact`。详细规则见
[`references/drift-reconciliation.md`](references/drift-reconciliation.md)。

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
