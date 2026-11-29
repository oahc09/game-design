import {stripVTControlCharacters} from 'node:util';

const names = {'water-sort': '水排序', platformer: '平台跳跃', 'card-game': '卡牌对决', 'tower-defense': '塔防'};
const scenes = {original: '原场景', challenge: '挑战'};
const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
export const escapeHtml = value => stripVTControlCharacters(String(value)).replace(/[&<>"']/g, char => entities[char]);
const ms = duration => duration == null ? '未测' : escapeHtml(duration) + ' ms';
const resultKey = row => row.game + '/' + row.scene;

function failure(text, label = '') {
  if (!text) return '';
  return `<p><strong>${escapeHtml(label)}</strong></p><pre>${escapeHtml(text)}</pre>`;
}

export function renderBrowserReport(report, {comparison, comparisonError} = {}) {
  const byScene = new Map((comparison?.results ?? []).map(row => [resultKey(row), row]));
  const rows = report.results.map(row => {
    const diff = byScene.get(resultKey(row));
    const delta = diff?.duration_delta_ms;
    const change = diff && [
      diff.regression && '回归', diff.new_failure && '新失败', diff.recovered && '已恢复',
    ].filter(Boolean).join('／');
    const baseline = comparison
      ? `<td data-label="基线">${escapeHtml(diff.baseline.status)} · ${ms(diff.baseline.duration_ms)}</td>
         <td data-label="耗时差">${delta == null ? '不可比' : (delta > 0 ? '+' : '') + ms(delta)}</td>
         <td data-label="变化">${escapeHtml(change || '—')}</td>` : '';
    const reasons = [
      failure(diff?.baseline.error, '基线原因'),
      failure(row.error, '当前原因'),
    ].join('') || '—';
    const name = (names[row.game] ?? row.game) + ' · ' + (scenes[row.scene] ?? row.scene);
    return `<tr${diff?.regression ? ' class="regression"' : ''}>
      <th scope="row">${escapeHtml(name)}</th>
      <td data-label="当前结果"><span class="status ${row.status === 'PASS' ? 'pass' : 'other'}">${escapeHtml(row.status)}</span></td>
      <td data-label="当前耗时">${ms(row.duration_ms)}</td>${baseline}<td data-label="失败或未运行原因">${reasons}</td>
    </tr>`;
  }).join('\n');
  const summary = report.summary;
  const comparisonSummary = comparison?.summary;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>浏览器验收报告</title>
<style>
:root { color-scheme: light; font: 16px system-ui, sans-serif; color: #19332c; background: #eff5ef; }
body { margin: 0; }
main { max-width: 1120px; margin: 38px auto; padding: 0 16px; }
h1 { margin: 0 0 10px; font-size: clamp(1.7rem, 4vw, 2.6rem); }
p { margin: 8px 0; }
.table-wrap { margin-top: 20px; overflow-x: auto; }
table { width: 100%; border-collapse: collapse; background: #fcfefa; }
caption { text-align: left; padding: 0 0 8px; font-weight: 700; }
th, td { padding: 12px; text-align: left; vertical-align: top; border-bottom: 1px solid #d4e2d7; }
thead { background: #dcebe0; }
.regression { background: #fff1ea; }
.status { font-weight: 700; }
.pass { color: #255e42; }
.other { color: #963c2a; }
pre { margin: 4px 0 8px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: .85rem; }
th:first-child { min-width: 110px; }
@media (max-width: 700px) {
  table, tbody { display: block; }
  thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  tr { display: grid; padding: 10px 12px; border-bottom: 1px solid #d4e2d7; }
  th, td { padding: 4px 0; border: 0; min-width: 0; }
  td::before { content: attr(data-label) "："; color: #405e51; }
}
</style>
</head>
<body><main>
<p><a href="./history.html">← 验收历史</a></p>
<h1>浏览器验收报告</h1>
<p><strong>${escapeHtml(report.status)}</strong> · ${escapeHtml(summary.passed)}/${escapeHtml(report.results.length)} 通过 · ${escapeHtml(summary.failed)} 失败 · ${escapeHtml(summary.not_run)} 未运行</p>
<p>开始时间 ${escapeHtml(report.started_at)} · 总耗时 ${ms(report.duration_ms)} · 临时服务${report.service.closed ? '已关闭' : '未确认关闭'}</p>
${comparisonSummary
  ? `<p id="comparison-summary">基线 ${escapeHtml(comparison.baseline.status)} → 当前 ${escapeHtml(comparison.current.status)} · ${escapeHtml(comparisonSummary.regressions)} 项回归 · ${escapeHtml(comparisonSummary.new_failures)} 项新失败 · ${escapeHtml(comparisonSummary.recovered)} 项恢复</p>`
  : (comparisonError ? failure(comparisonError, '基线对比失败') : '<p>未指定基线报告</p>')}
${failure(report.error, '验收错误')}
<div class="table-wrap"><table>
<caption>八个场景的验收结果</caption>
<thead><tr><th scope="col">场景</th><th scope="col">当前结果</th><th scope="col">当前耗时</th>
${comparison ? '<th scope="col">基线结果及耗时</th><th scope="col">耗时差</th><th scope="col">变化</th>' : ''}
<th scope="col">失败或未运行原因</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
</main></body>
</html>
`;
}
