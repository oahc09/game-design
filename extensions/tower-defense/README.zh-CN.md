# 塔防运行时扩展

通过共享扩展注册表 `extensions/index.mjs` 取得 `tower_defense`。最小原型采用 60 Hz 固定步进、单条正交网格路径、预先配置的波次和一种塔。敌人按配置的 tick 间隔前进一格。摆塔使用 `{command:'place', cell:[x,y]}`，等待使用 `NOOP` 或 `{command:'wait'}`。

`previewPlacement(cell)` 与实际放置共用规则。越界、路线占用、已有塔和金币不足均拒绝，无状态修改或扣款。路径固定，放置只能在路线之外，当前范围包含固定路线保护、即时伤害与固定塔种。分支寻路、飞行弹体、升级和出售留作后续。试玩页提供一条固定路线与两波敌人。

同一 tick 内依次放置、生成敌人、行进与漏怪、攻击、结算。索敌优先路线进度，进度相同按生成 ID。被击杀的敌人立即移除并只奖励一次，漏怪不获奖。基地归零优先判负，剩余波次和敌人全部处理完且基地存活时判胜。测试验证无副作用预览、路径拒绝、同进度索敌、同 tick 漏怪与击杀、胜负、标准重放和 30／60／144 调度下的最终状态一致性。

```powershell
node --test extensions/tower-defense/runtime.test.mjs
```

启动 `node tools/serve.mjs` 后，访问 `/extensions/tower-defense/play.html`。
