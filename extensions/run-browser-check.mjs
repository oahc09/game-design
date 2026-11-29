import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {basename, dirname, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {compareBrowserReports} from './compare-browser-reports.mjs';
import {renderBrowserReport} from './browser-report-html.mjs';
import {historyName, updateBrowserHistory} from './browser-report-history.mjs';
import {unstartedBrowserReport, verifyBrowser} from './verify-browser.mjs';

let reportPath, baselinePath;
try {
  const {values} = parseArgs({
    options: {report: {type: 'string'}, baseline: {type: 'string'}},
  });
  if (values.report === '' || values.baseline === '') throw new Error('报告路径不能为空');
  reportPath = resolve(values.report ?? `output/browser-check/report-${Date.now()}-${process.pid}.json`);
  baselinePath = values.baseline === undefined ? null : resolve(values.baseline);
  const htmlName = basename(reportPath).replace(/\.json$/i, '') + '.html';
  if (htmlName.toLowerCase() === historyName || basename(reportPath).toLowerCase() === historyName) {
    throw new Error('history.html 是历史首页保留路径');
  }
  const pathKey = path => process.platform === 'win32' ? path.toLowerCase() : path;
  if (baselinePath && pathKey(baselinePath) === pathKey(reportPath)) throw new Error('基线报告和当前报告必须使用不同路径');
} catch (error) {
  console.error(error.message);
  console.error('用法：node extensions/run-browser-check.mjs [--baseline <基线报告>] [--report <新文件路径>]');
  process.exit(2);
}

const startedAt = new Date().toISOString();
const begin = performance.now();
const host = '127.0.0.1';
const controller = new AbortController();
let service, finished, lines, timer, origin, report, runError;
let serviceClosed = null;
let interrupted = 0;
const stop = () => {
  if (service?.pid && service.exitCode === null && service.signalCode === null) service.kill();
};
const interrupt = code => {
  interrupted = code;
  controller.abort();
  stop();
};
const onInterrupt = () => interrupt(130);
const onTerminate = () => interrupt(143);
process.once('SIGINT', onInterrupt);
process.once('SIGTERM', onTerminate);
process.once('exit', stop);

try {
  const probe = createServer();
  probe.listen(0, host);
  await once(probe, 'listening');
  const {port} = probe.address();
  const closed = once(probe, 'close');
  probe.close();
  await closed;
  if (controller.signal.aborted) throw new Error('验收中断');

  origin = `http://${host}:${port}`;
  const script = fileURLToPath(new URL('../tools/serve.mjs', import.meta.url));
  service = spawn(process.execPath, [script], {
    env: {...process.env, PORT: String(port)},
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  finished = new Promise(done => service.once('close', done));
  lines = createInterface({input: service.stdout});
  await new Promise((resolve, reject) => {
    service.once('error', reject);
    service.once('exit', (code, signal) => reject(new Error(`试玩服务启动中止 (${signal ?? code})`)));
    lines.on('line', line => {
      if (line === `Game Design Lab: ${origin}`) resolve();
    });
    timer = setTimeout(() => reject(new Error('试玩服务启动超时')), 5000);
  });
  clearTimeout(timer);
  console.log(`试玩服务已启动 ${origin}`);
  report = await verifyBrowser(origin, {signal: controller.signal});
} catch (error) {
  runError = error.message;
  console.error(runError);
} finally {
  clearTimeout(timer);
  lines?.close();
  stop();
  if (finished) {
    await finished;
    serviceClosed = true;
    console.log(`试玩服务已关闭 ${origin}`);
  }
  process.removeListener('exit', stop);
  process.removeListener('SIGINT', onInterrupt);
  process.removeListener('SIGTERM', onTerminate);
}
if (!report) {
  report = unstartedBrowserReport(runError);
  for (const item of report.results) console.log(`[${item.status}] ${item.game} · ${item.scene}`);
  console.log(`浏览器验收：0/${report.results.length} 通过，0 失败，${report.results.length} 未运行`);
}

const count = status => report.results.filter(result => result.status === status).length;
const exitCode = interrupted || (runError || report.passed !== report.results.length ? 1 : 0);
const payload = {
  schema_version: 1,
  status: exitCode === 0 ? 'PASS' : 'FAIL',
  started_at: startedAt,
  duration_ms: Math.round(performance.now() - begin),
  exit_code: exitCode,
  error: runError ?? report.setup_error ?? (interrupted ? '验收中断' : null),
  summary: {passed: report.passed, failed: count('FAIL'), not_run: count('NOT_RUN')},
  service: {origin: origin ?? null, closed: serviceClosed},
  results: report.results,
};
process.exitCode = exitCode;
let saved = false;
try {
  await mkdir(dirname(reportPath), {recursive: true});
  await writeFile(reportPath, JSON.stringify(payload, null, 2) + '\n', {flag: 'wx'});
  saved = true;
  console.log(`JSON 报告 ${reportPath}`);
} catch (error) {
  console.error(`无法保存 JSON 报告：${error.message}`);
  process.exitCode ||= 1;
}

let comparison, comparisonError;
const reportStem = reportPath.replace(/\.json$/i, '');
if (saved && baselinePath) {
  try {
    comparison = await compareBrowserReports(baselinePath, reportPath);
    process.exitCode ||= comparison.exit_code;
    const comparisonPath = reportStem + '.comparison.json';
    try {
      await writeFile(comparisonPath, JSON.stringify(comparison, null, 2) + '\n', {flag: 'wx'});
      console.log(`对比 JSON 报告 ${comparisonPath}`);
    } catch (error) {
      console.error('无法保存对比 JSON 报告：' + error.message);
      process.exitCode ||= 1;
    }
  } catch (error) {
    comparisonError = error.message;
    console.error('报告对比失败：' + comparisonError);
    process.exitCode = interrupted || 2;
  }
}

if (saved) {
  const htmlPath = reportStem + '.html';
  try {
    await writeFile(htmlPath, renderBrowserReport(payload, {comparison, comparisonError}), {flag: 'wx'});
    console.log(`HTML 报告 ${htmlPath}`);
    try {
      const history = await updateBrowserHistory(dirname(reportPath));
      console.log(`报告历史 ${history}`);
    } catch (error) {
      console.error('无法更新验收历史：' + error.message);
      process.exitCode ||= 1;
    }
  } catch (error) {
    console.error('无法保存 HTML 报告：' + error.message);
    process.exitCode ||= 1;
  }
}
