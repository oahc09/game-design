import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const games = [['water-sort', '水排序'], ['platformer', '平台跳跃'], ['card-game', '卡牌对决'], ['tower-defense', '塔防']];
const scenes = [['original', '原场景'], ['challenge', '挑战']];
export const browserScenarioCases = games.flatMap(([game, name]) => scenes.map(([scene, label]) => ({
  key: game + '/' + scene, title: name + ' · ' + label,
})));
export function parseBrowserReport(report) {
  const expected = new Set(browserScenarioCases.map(item => item.key));
  const statuses = new Set(['PASS', 'FAIL', 'NOT_RUN']);
  if (report?.schema_version !== 1 || !Array.isArray(report.results)) {
    throw new Error('需要 schema_version 1 的浏览器验收报告');
  }
  if (!['PASS', 'FAIL'].includes(report.status)) throw new Error('缺少有效的报告状态');
  const results = new Map();
  for (const result of report.results) {
    if (!result || typeof result !== 'object') throw new Error('存在无效场景记录');
    const key = result.game + '/' + result.scene;
    if (!expected.has(key) || results.has(key)) throw new Error('未知或重复场景 ' + key);
    const {status, duration_ms: duration, error} = result;
    if (!statuses.has(status)
      || (status === 'NOT_RUN' ? duration !== null : !Number.isFinite(duration) || duration < 0)
      || (status === 'PASS' ? error !== null : typeof error !== 'string' || !error.trim())) {
      throw new Error('状态、耗时或失败原因无效 ' + key);
    }
    results.set(key, result);
  }
  const missing = browserScenarioCases.filter(item => !results.has(item.key)).map(item => item.key);
  if (missing.length) throw new Error('缺少场景 ' + missing.join('、'));
  return {status: report.status, results};
}

async function readReport(path) {
  try {
    return parseBrowserReport(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    throw new Error(path + '：' + error.message);
  }
}

export function compareScenario(before, after) {
  const sceneResult = ({status, duration_ms, error}) => ({status, duration_ms, error});
  return {
    game: before.game,
    scene: before.scene,
    baseline: sceneResult(before),
    current: sceneResult(after),
    duration_delta_ms: before.duration_ms === null || after.duration_ms === null
      ? null : after.duration_ms - before.duration_ms,
    regression: before.status === 'PASS' && after.status !== 'PASS',
    new_failure: after.status === 'FAIL' && before.status !== 'FAIL',
    recovered: before.status !== 'PASS' && after.status === 'PASS',
  };
}

export function orderedBrowserScenarios(report) {
  const {results} = parseBrowserReport(report);
  return browserScenarioCases.map(({key, title}) => ({...results.get(key), title}));
}

function durationText(base, current, delta) {
  const value = ms => ms === null ? '未测' : ms + ' ms';
  const times = value(base) + ' → ' + value(current);
  if (delta === null) return times + '（无可比耗时）';
  return times + '（' + (delta > 0 ? '+' : '') + delta + ' ms）';
}

function reason(label, error) {
  console.log('  ' + label + '：' + error.replace(/\r?\n/g, '\n    '));
}

export async function compareBrowserReports(basePath, currentPath) {
  const [base, current] = await Promise.all([readReport(basePath), readReport(currentPath)]);
  let regressions = 0, newFailures = 0, recovered = 0;
  const results = [];
  console.log(`浏览器验收对比：基线 ${base.status} → 当前 ${current.status}`);
  for (const {key, title} of browserScenarioCases) {
    const before = base.results.get(key);
    const after = current.results.get(key);
    const result = compareScenario(before, after);
    const {regression, new_failure: newFailure, recovered: recovery, duration_delta_ms: delta} = result;
    results.push(result);
    if (regression) regressions++;
    if (newFailure) newFailures++;
    if (recovery) recovered++;
    const labels = [];
    if (regression) labels.push('回归');
    if (newFailure) labels.push('新失败');
    if (recovery) labels.push('已恢复');
    const change = labels.length ? ' [' + labels.join('／') + ']' : '';
    console.log(`${title}：${before.status} → ${after.status}${change} · ${durationText(before.duration_ms, after.duration_ms, delta)}`);
    if (before.error && before.error === after.error) reason('两次原因', before.error);
    else {
      if (before.error) reason('基线原因', before.error);
      if (after.error) reason('当前原因', after.error);
    }
  }
  console.log(`汇总：8 个场景，${regressions} 项回归，${newFailures} 项新失败，${recovered} 项恢复`);
  return {
    schema_version: 1,
    kind: 'browser-report-comparison',
    baseline: {path: resolve(basePath), status: base.status},
    current: {path: resolve(currentPath), status: current.status},
    summary: {scenes: results.length, regressions, new_failures: newFailures, recovered},
    exit_code: regressions || newFailures ? 1 : 0,
    results,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length !== 2) {
    console.error('用法：node extensions/compare-browser-reports.mjs <基线报告> <当前报告>');
    process.exitCode = 2;
  } else {
    try {
      process.exitCode = (await compareBrowserReports(...args)).exit_code;
    } catch (error) {
      console.error(error.message);
      process.exitCode = 2;
    }
  }
}
