# 平台跳跃运行时扩展

通过 `extensions/index.mjs` 取得 `platformer`。共享扩展注册表同时支持水排序和原六类玩法，水排序原入口继续可用。主注册表及既有导出范围保持原样。

| 契约 | 约定 |
|---|---|
| 坐标 | y 向下。平台为 `[left, top, width, height]`，玩家和检查点使用胶囊中心 x、脚底 y。胶囊顶端为 `y - height`。 |
| 物理 | 60 Hz 固定步进。默认水平速度 5、跳跃速度 9（单位/秒），重力 24（单位/秒²），胶囊半径 0.3、高 1.5。 |
| 碰撞 | 先更新水平位置，再检查下降步的垂直路径。脚底经过平台顶面且胶囊水平投影与平台相交时，取最先经过的顶面。侧面、底面和上升路径允许穿过。 |
| 恢复 | 地面可设检查点，初始检查点默认是出生位置。脚底超过最低平台底面 12 单位时恢复位置、清零双轴速度并重新判断支撑。 |
| 事件 | 接受地面跳跃时发出 `JUMP`，设置检查点时发出带坐标的 `CHECKPOINT`。每次落到顶面发出 `LAND`，先于本步 `COLLIDE`。持续站立每 tick 发一次 `COLLIDE`，无重复 `LAND`。恢复使用 `{type:'CHECKPOINT', recovered:true}`。 |

标准动作有 `NOOP`、`LEFT`、`RIGHT`、`JUMP`、`CHECKPOINT`，也接受历史轨迹中的结构化水平输入和跳跃、检查点信号。跳跃和检查点由调用端按键沿触发，运行时每次处理一个固定 tick。试玩页复用该运行时，页面以落在终点旗的平台上为过关条件。

验证复用 gd-071 的两份候选源码及原移动、跳跃和检查点输入。y 向下候选提供逐 tick 对照，y 向上候选用于交叉验证跳跃、落地与恢复后速度归零。按原 12 个 seed、3 个用例、30／60／144 Hz 渲染时间调度及双执行核对 216 条完整轨迹。另验证多顶面跨越时选择第一个顶面和标准确定性重放。三档时间调度由 Node 中的 `FixedStepClock` 驱动。浏览器试玩另行核对了固定关卡中脚底与平台顶面的对齐。

```powershell
node --test extensions/platformer/runtime.test.mjs extensions/water-sort/runtime.test.mjs
```

打飞机／卡牌 A/B 离线预检输出与登记报告逐字节一致，原验收门槛和冻结输入保持不变。正式 M7 为 `BLOCKED`，trials 为 0。

启动 `node tools/serve.mjs` 后，访问 `/extensions/platformer/play.html`。
