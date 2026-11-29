# 扩展玩法试玩

从仓库根目录启动 `node tools/serve.mjs` 后，在本机服务打开 [试玩首页](index.html)，也可直接访问以下入口。

| 试玩页 | 操作 |
|---|---|
| [平台跳跃](platformer/play.html) | 方向键或屏幕按钮移动，空格跳跃，C 设置检查点，越过缺口抵达终点。 |
| [卡牌对决](card-game/play.html) | 双人同屏。查看手牌、抽牌、出牌和结束回合。交接时隐藏手牌，下一位玩家主动查看。 |
| [塔防](tower-defense/play.html) | 点击空地或使用方向键和 Enter 布塔，开始两波防守。 |
| [水排序](water-sort/play.html) | 点击试管或用方向键与 Enter，按颜色完成排序。 |

本轮在本地浏览器以真实键鼠／按钮操作核对了平台跳跃的落地、检查点恢复和终点，卡牌的交接、抽牌、致胜和重开，以及塔防的非法摆塔拒绝、两波防守取胜、基地失守与重开。浏览器状态、终局截图和窄屏布局均已复核。

三个新页面均使用共享扩展注册表取得权威运行时。正式 M7 保持 `BLOCKED`，trials 为 0。

## 固定挑战

试玩首页和各玩法页都可以在原场景与挑战之间切换。直接打开 `play.html?scene=challenge` 进入挑战。重开恢复当前场景的初态。

| 玩法 | 挑战 | 浏览器验收 |
|---|---|---|
| 水排序 | 四层试管，三种颜色和一根备用管 | 死局、11 步完成、重开 |
| 平台跳跃 | 两段逐级抬高的平台 | 跳跃、检查点恢复、抵达终点、重开 |
| 卡牌对决 | 每回合 2 点法力，固定牌序 | 交接隐藏手牌、致胜、重开 |
| 塔防 | 弯道、三波敌人、基地 1 点生命 | 基地失守、三波防守成功、重开 |

四个场景均通过实际键鼠／按钮输入核验，原场景回归与 8 项运行时测试通过。固定挑战设定只用于本地试玩。冻结输入校验通过，A/B 预检报告摘要一致。正式 M7 保持 `BLOCKED`，trials 为 0。

## 复跑浏览器验收

在仓库根目录执行：

```powershell
node extensions/run-browser-check.mjs
```

入口会在临时回环端口启动试玩服务，逐项打印八个场景的 `PASS`、`FAIL` 或 `NOT_RUN`，退出时关闭本次启动的服务。存在失败或未运行项时返回非零状态码。

临时服务关闭后，脚本将 JSON 默认保存到 `output/browser-check/report-<时间戳>-<进程ID>.json`，并打印路径。可通过下列命令指定一个新文件：

```powershell
node extensions/run-browser-check.mjs --report output/browser-check/my-run.json
```

报告包含总耗时、退出码、汇总计数、服务关闭状态，以及每个场景的 `status`、`duration_ms` 和 `error`。未运行场景的耗时为 `null`，通过场景的错误为 `null`。浏览器启动失败时也会生成报告，逐项记录未运行原因。指定的报告文件若已存在会保留原文件。


脚本使用 Playwright 1.62.1 和 Chromium。若当前 Node 环境没有 Playwright，可在本机临时安装。以下命令不改项目依赖声明和锁文件：

```powershell
npm install --no-save --package-lock=false playwright@1.62.1
npx playwright install chromium
```

已有 Playwright 和 Chromium 的环境可以直接运行，也可通过 `GD_BROWSER_EXECUTABLE` 指定本机浏览器。若要验收一个已经运行的试玩服务，使用 `node extensions/verify-browser.mjs http://127.0.0.1:8215`。

验收覆盖八个场景的首页入口、场景切换、浏览器真实输入、终局、重开和返回首页。平台跳跃检查坠落恢复和抵达终点，卡牌检查交接隐藏手牌和致胜，水排序与塔防检查胜负两条路线。使用现有帧推进接口控制时间，所有玩法操作通过实际点击和按键完成。任何断言或页面错误都会使脚本退出失败。

## 对比浏览器验收报告

给一键验收传入 `--baseline`，即可在关闭临时服务并保存当前报告后自动输出八个场景的差异。省略 `--report` 时，当前报告仍保存到默认的新文件。

```powershell
node extensions/run-browser-check.mjs --baseline output/browser-check/baseline.json --report output/browser-check/current.json
```

对比结果另存为同目录的 `current.comparison.json`，路径由当前报告名派生。JSON 包含基线与当前报告路径、八个场景两次的状态、耗时、错误、耗时差、变化标记及回归汇总。任一耗时未测时，耗时差为 `null`。终端逐项说明和汇总继续输出，已存在的对比文件会保留。

验收还会在同目录生成 `current.html`。可双击离线查看八个场景的结果、耗时、基线差异和失败原因。HTML 自带样式，试玩服务关闭后仍可打开。省略基线时，HTML 保留本次结果和耗时。已存在的 HTML 文件会保留。

当前报告与基线须使用不同路径。当前验收有场景未通过，或对比发现回归或新失败，命令返回非零。基线格式错误时，已生成的当前报告仍保留，命令返回 2。当前报告的 `exit_code` 记录的是浏览器验收结果。

传入两份一键验收生成的 JSON 报告，先基线、后当前。

```powershell
node extensions/compare-browser-reports.mjs output/browser-check/baseline.json output/browser-check/current.json
```

命令按玩法和场景 ID 配对，逐项列出状态变化、原耗时、当前耗时、差值和两次的失败原因。耗时差为当前减基线。任一场景未运行时，差值显示为不可比。耗时仅作参考。

- 回归是基线通过、当前失败或未运行。新失败是当前失败、基线未失败。已恢复是基线失败或未运行、当前通过。
- 退出码 1 表示有回归或新失败，0 表示没有这两类变化。既有失败仍显示在结果中。报告格式错误、场景缺失或重复时返回 2。

## 离线查看验收历史

每次保存完整的验收 JSON 和 HTML 后，脚本更新报告所在目录的 `history.html`。默认打开 `output/browser-check/history.html`。用 `--report` 指定其他目录时，每个目录维护自己的历史首页。

首页按开始时间（UTC）倒序列出通过数、回归数和基线，并链接同目录的 HTML、验收 JSON 与可用的对比 JSON。没有对比报告的记录显示「未对比」。历史更新保留已保存的报告。离线转移时，将首页和报告文件一起复制。

历史首页支持组合筛选通过状态、回归情况和基线。`未对比` 与 `无回归` 分别显示。清空筛选后恢复全部记录，仍按开始时间倒序。筛选可离线使用。
