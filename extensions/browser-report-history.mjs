import {randomUUID} from 'node:crypto';
import {readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {escapeHtml} from './browser-report-html.mjs';

export const historyName = 'history.html';
const marker = '<!-- Generated browser acceptance history -->';
const href = name => './' + encodeURIComponent(name);
const prefix = '.browser-history-';
const count = value => Number.isSafeInteger(value) && value >= 0;
const reportStem = name => name.replace(/\.json$/i, '');
const key = item => item?.game + '/' + item?.scene;

async function readJson(path) {
  try {
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return null;
  }
}

function matchesReport(comparison, report, name) {
  if (comparison?.kind !== 'browser-report-comparison' || comparison.schema_version !== 1
    || typeof comparison.baseline?.path !== 'string' || typeof comparison.current?.path !== 'string'
    || basename(comparison.current.path) !== name
    || !count(comparison.summary?.regressions) || !Array.isArray(comparison.results)
    || comparison.results.length !== report.results.length) return false;
  const rows = new Map(comparison.results.map(row => [key(row), row?.current]));
  return report.results.every(row => {
    const current = rows.get(key(row));
    return current && row && current.status === row.status && current.duration_ms === row.duration_ms && current.error === row.error;
  });
}

async function historyRows(directory, names) {
  const files = new Set(names);
  const rows = [];
  for (const name of names) {
    const stem = reportStem(name);
    const html = stem + '.html';
    if (!files.has(html)) continue;
    const report = await readJson(join(directory, name));
    const timestamp = Date.parse(report?.started_at);
    const summary = report?.summary;
    if (report?.schema_version !== 1 || !['PASS', 'FAIL'].includes(report.status)
      || !Number.isFinite(timestamp) || !count(summary?.passed) || !count(summary?.failed)
      || !count(summary?.not_run) || summary.passed + summary.failed + summary.not_run !== 8
      || !Array.isArray(report.results) || report.results.length !== 8) continue;
    const candidate = stem + '.comparison.json';
    const comparison = files.has(candidate) ? await readJson(join(directory, candidate)) : null;
    const valid = matchesReport(comparison, report, name);
    rows.push({name, html, report, timestamp, comparison: valid ? comparison : null, comparisonFile: candidate});
  }
  return rows.sort((a, b) => b.timestamp - a.timestamp || a.name.localeCompare(b.name));
}

function render(rows) {
  const body = rows.map(({name, html, report, comparison, comparisonFile}) => `
    <tr>
      <th scope="row"><time datetime="${escapeHtml(report.started_at)}">${escapeHtml(report.started_at)}</time><small>${escapeHtml(name)}</small></th>
      <td data-label="通过"><strong class="${report.status === 'PASS' ? 'pass' : 'fail'}">${report.status}</strong> · ${report.summary.passed}/8</td>
      <td data-label="回归">${comparison ? comparison.summary.regressions : '未对比'}</td>
      <td data-label="基线">${comparison ? escapeHtml(basename(comparison.baseline.path)) : '—'}</td>
      <td data-label="报告"><a href="${href(html)}">HTML</a> <a href="${href(name)}">JSON</a>${comparison ? ' <a href="' + href(comparisonFile) + '">对比 JSON</a>' : ''}</td>
    </tr>`).join('');
  return `<!doctype html>
${marker}
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>浏览器验收历史</title>
<style>
:root { color-scheme: light; font: 16px system-ui, sans-serif; color: #19332c; background: #eff5ef; }
body { margin: 0; }
main { max-width: 1080px; padding: 0 16px; margin: 40px auto; }
h1 { margin-bottom: 8px; }
p { color: #415e51; }
table { width: 100%; border-collapse: collapse; background: #fcfefa; }
th, td { padding: 12px; text-align: left; border-bottom: 1px solid #d4e2d7; overflow-wrap: anywhere; }
thead { background: #dcebe0; }
small { display: block; font-weight: 400; margin-top: 4px; }
a { color: #255e42; display: inline-block; margin-right: 8px; }
a:focus-visible { outline: 3px solid #307257; }
.pass { color: #255e42; }
.fail { color: #963c2a; }
@media (max-width: 700px) {
  table, tbody { display: block; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tr { display: grid; padding: 10px 12px; border-bottom: 1px solid #d4e2d7; }
  th, td { padding: 4px 0; border: 0; }
  td::before { content: attr(data-label) "："; color: #405e51; }
}
</style></head><body><main>
<h1>浏览器验收历史</h1>
<p>本目录共 ${rows.length} 次验收，按开始时间倒序排列。</p>
<table><thead><tr><th scope="col">开始时间 UTC</th><th scope="col">通过</th><th scope="col">回归</th><th scope="col">基线</th><th scope="col">报告</th></tr></thead>
<tbody>${body}</tbody></table>
</main></body></html>
`;
}

async function listReports(directory) {
  return (await readdir(directory, {withFileTypes: true})).filter(entry => entry.isFile()
    && !entry.name.startsWith(prefix) && entry.name !== historyName).map(entry => entry.name).sort();
}

export async function updateBrowserHistory(directory) {
  const index = join(directory, historyName);
  try {
    if (!(await readFile(index, 'utf8')).startsWith('<!doctype html>\n' + marker)) {
      throw new Error(historyName + ' 已存在，且不属于浏览器验收历史');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const temp = join(directory, prefix + randomUUID() + '.tmp');
  try {
    let names = await listReports(directory);
    for (;;) {
      await writeFile(temp, render(await historyRows(directory, names)), {flag: 'wx'});
      await rename(temp, index);
      const latest = await listReports(directory);
      if (names.length === latest.length && names.every((name, i) => name === latest[i])) return index;
      names = latest;
    }
  } finally {
    await rm(temp, {force: true});
  }
}
