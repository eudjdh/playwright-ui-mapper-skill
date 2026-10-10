# Playwright UI Mapper Skill

一个面向 Agent 的 Playwright UI 探索与测试生成 Skill。它把首次探索得到的页面知识沉淀为
YAML 页面地图，再基于独立的流程定义生成 Playwright TypeScript 测试。后续 Agent 优先复用
这些资产，仅在页面发生漂移时定向重探。

## 解决的问题

- Agent 每次编写 UI 测试都重新探索页面，成本高且结果不一致。
- 页面增加、删除或重命名按钮后，旧 Locator 失效。
- 自动修复测试时容易把产品回归错误地“修绿”。
- 登录状态、截图、Trace 和业务文件容易意外进入 Git。

本 Skill 将三种事实分开：

| 资产 | 回答的问题 |
|---|---|
| `page-map.yaml` | 页面现在是什么样，元素如何稳定定位 |
| `flow.yaml` | 产品流程应该做什么、成功标准是什么 |
| `*.spec.ts` | 如何执行并验证该流程 |

## 目录

```text
.
├── SKILL.md
├── references/              # Agent 按需读取的详细协议
├── schemas/                 # 页面地图、流程和漂移报告 Schema
├── templates/               # 可复制到测试项目的模板
├── scripts/                 # 校验与差异分析工具
├── tests/                   # 工具自测
└── examples/                # 不含真实地址或凭据的示例
```

## 安装到 Agent Skills

将本仓库目录放入 Agent 能扫描 Skill 的位置，例如：

```text
.opencode/skills/playwright-ui-mapper/
~/.config/opencode/skills/playwright-ui-mapper/
~/.agents/skills/playwright-ui-mapper/
```

也可以把仓库路径登记到 Agent 平台的 Skill 目录中。安装或更新后需要重启 Agent 客户端，
使配置期加载的 Skill 生效。

## 开发与校验

```bash
npm install
npm test
npm run validate:examples
```

探索阶段需要 Agent 可访问 Playwright MCP、playwright-cli 或原生 Playwright。生成的测试项目
需要自行安装 `@playwright/test`；本仓库的校验工具不会下载浏览器。

校验任意目标项目中的资产：

```bash
node scripts/validate-assets.mjs \
  --page-map path/to/page-map.yaml \
  --flow path/to/flow.yaml
```

比较两份页面地图：

```bash
node scripts/diff-page-map.mjs \
  --baseline old-page-map.yaml \
  --observed current-page-map.yaml \
  --flow flow.yaml \
  --output reports/ui-drift.json
```

退出码：

| Code | 含义 |
|---|---|
| `0` | 校验通过，或没有漂移 |
| `1` | 文件无效，或存在需要显式复核的契约变化 |
| `2` | 检测到安全结构变化，可由 Agent 更新页面地图 |

`2` 不代表失败，也不代表已经更新；它用于区分“可安全协调的结构漂移”和“需要人工判断的
产品契约变化”。

## 推荐的目标项目结构

```text
e2e/
├── page-maps/
├── flows/
├── tests/
├── reports/       # gitignore
├── evidence/      # gitignore
└── .auth/         # gitignore
```

## UI 漂移策略

- 新增但未被流程引用的控件：更新页面清单，并报告覆盖缺口。
- 元素移动或改名：确认语义和结果不变后更新 Locator。
- 流程依赖元素删除：保持测试失败，不得自动删除测试步骤。
- 新增必填字段或行为结果变化：标记 `review-required`。
- 权限或功能开关差异：记录为 variant，不覆盖默认页面地图。

详细规则见 [`references/drift-reconciliation.md`](references/drift-reconciliation.md)。

探索工具适配见
[`references/playwright-tool-adapters.md`](references/playwright-tool-adapters.md)。

## 安全

- 仓库和 Skill 中不得出现被测站点地址、账号或密码。
- 认证信息从运行时环境变量或人工登录获得。
- 手动登录适合首次探索，不适合无人值守 CI。
- CI 应使用专用测试账号、API 登录或受控的短期认证状态。
- 默认只读；写测试必须使用隔离数据，并在 `finally` 中清理和回读确认。

## License

MIT
