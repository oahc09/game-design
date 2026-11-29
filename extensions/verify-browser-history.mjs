import assert from 'node:assert/strict';
import {copyFile, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {updateBrowserHistory} from './browser-report-history.mjs';

const [reportArg] = process.argv.slice(2);
if (!reportArg?.toLowerCase().endsWith('.json') || process.argv.length !== 3) {
  console.error('用法：node extensions/verify-browser-history.mjs <验收报告.json>');
  process.exit(2);
}

const reportPath = resolve(reportArg);
const sources = [reportPath, reportPath.slice(0, -5) + '.html'];
const originalBytes = await Promise.all(sources.map(path => readFile(path)));
const root = resolve(tmpdir());
const directory = await mkdtemp(join(root, 'game-design-offline-history-'));
assert.equal(dirname(resolve(directory)), root);
let browser;

try {
  await copyFile(sources[0], join(directory, 'run.json'));
  await copyFile(sources[1], join(directory, 'run.html'));
  const history = await updateBrowserHistory(directory);
  const watchedFiles = [history, join(directory, 'run.json'), join(directory, 'run.html')];
  const watchedBytes = await Promise.all(watchedFiles.map(path => readFile(path)));
  const {chromium} = createRequire(import.meta.url)('playwright');
  browser = await chromium.launch({executablePath: process.env.GD_BROWSER_EXECUTABLE || undefined});
  const context = await browser.newContext({offline: true, acceptDownloads: true});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(pathToFileURL(history).href);
  assert.equal(await page.locator('#history-records tr').count(), 1, '验收报告已收录');
  await page.locator('#report-import input[data-target=before]').setInputFiles(reportPath);
  await page.locator('#imported-reports li').waitFor();

  const localKey = 'game-design/browser-imports/v1:';
  const viewKey = 'game-design/browser-restore-history-view/v1:';
  const stored = key => page.evaluate(key => localStorage.getItem(key + location.pathname), key);
  const localState = await page.evaluate(key => {
    const storageKey = key + location.pathname;
    const state = JSON.parse(localStorage.getItem(storageKey));
    state.restores = [{id: 'local-fixture', restored: ['local.json'], skipped: [], undone_count: null}];
    const snapshot = JSON.stringify(state);
    localStorage.setItem(storageKey, snapshot);
    return snapshot;
  }, localKey);

  const views = ['manual', 'first', 'second'].map((name, index) => ({
    name: name + '.json',
    batches: [{number: index + 1, restored: [name + '-report.json'], skipped: [], undone_count: null}],
    filters: {report_name: name},
  }));
  const manualFile = join(directory, views[0].name);
  const backupFile = join(directory, 'views-backup.json');
  await writeFile(manualFile, JSON.stringify({schema_version: 1, kind: 'browser-report-restore-history', batches: views[0].batches}));
  await writeFile(backupFile, JSON.stringify({schema_version: 1, kind: 'browser-report-restore-view-backup', views}));
  const backupBytes = await readFile(backupFile);
  const manualBytes = await readFile(manualFile);
  const viewerInput = page.locator('#restore-history-file');
  const viewChoice = page.locator('#restore-history-view-choice');
  await viewerInput.setInputFiles(manualFile);
  await viewChoice.getByRole('option', {name: /manual\.json/}).waitFor({state: 'attached'});
  const preview = page.locator('#restore-view-preview');
  const restoreInput = page.locator('#restore-history-view-backup');
  const restore = preview.getByRole('button', {name: '恢复勾选记录'});
  await page.clock.setFixedTime(new Date('2026-01-01T12:00:00Z'));
  const beforePreview = await stored(viewKey);
  await restoreInput.setInputFiles(backupFile);
  await preview.waitFor();
  assert.ok(await preview.getByRole('checkbox', {name: /manual\.json/}).isDisabled());
  await preview.getByRole('checkbox', {name: /first\.json/}).check();
  assert.equal(await stored(viewKey), beforePreview, '确认前不写入');
  await restore.click();
  assert.equal(await viewChoice.locator('option').count(), 2, '只恢复勾选项');
  await page.clock.setFixedTime(new Date('2026-01-02T12:00:00Z'));
  await restoreInput.setInputFiles(backupFile);
  await preview.getByRole('checkbox', {name: /second\.json/}).check();
  await restore.click();

  const batches = page.locator('#restore-view-result');
  const batchChoice = batches.locator('#restore-view-batch-choice');
  const search = batches.getByRole('searchbox');
  await search.fill('first.json');
  assert.equal(await batchChoice.locator('option').count(), 2, '可查找恢复项与重复跳过项');
  const firstBatch = await batchChoice.locator('option').last().getAttribute('value');
  await search.fill('second.json');
  await batches.locator('[name=date_from_utc]').fill('2026-01-02');
  await batches.locator('[name=undo_status]').selectOption('pending');
  const selectedIds = await batchChoice.locator('option').evaluateAll(options => options.map(option => option.value));
  assert.equal(selectedIds.length, 1, 'UTC 起始日期排除上一批');
  async function exportFile(label) {
    const [download] = await Promise.all([page.waitForEvent('download'), batches.getByRole('button', {name: label}).click()]);
    const file = join(directory, download.suggestedFilename());
    await download.saveAs(file);
    return file;
  }
  const beforeExport = await stored(viewKey);
  const jsonFile = await exportFile('导出查看批次 JSON');
  const htmlFile = await exportFile('导出查看批次 HTML');
  const exported = JSON.parse(await readFile(jsonFile, 'utf8'));
  assert.deepEqual(exported.batches.map(batch => batch.id), selectedIds, '导出与筛选顺序一致');
  assert.equal(await stored(viewKey), beforeExport, '导出不写入');
  const document = await context.newPage();
  await document.goto(pathToFileURL(htmlFile).href);
  assert.equal(await document.locator('section.restore-export-batch').count(), selectedIds.length);
  assert.match(await document.locator('main').innerText(), /second\.json[\s\S]*未撤销/);
  await document.goto(pathToFileURL(jsonFile).href);
  assert.deepEqual(JSON.parse(await document.locator('body').innerText()), exported);
  await document.close();
  await viewerInput.setInputFiles(jsonFile);
  await viewChoice.getByRole('option', {name: /browser-restore-view-history\.json/}).waitFor({state: 'attached'});
  assert.equal(await page.locator('#restore-history-viewer-results details').count(), selectedIds.length);

  await page.reload();
  await batchChoice.selectOption(firstBatch);
  assert.deepEqual(await batches.locator('#restore-view-result-added li').allTextContents(), ['first.json']);
  await batches.getByRole('button', {name: '撤销所选查看记录恢复批次'}).click();
  await page.reload();
  await batchChoice.selectOption(firstBatch);
  assert.match(await batches.locator('#restore-view-undo-status').innerText(), /已撤销，移除 1 份/);
  assert.deepEqual((await viewChoice.locator('option').allTextContents()).map(text => text.split(' · ')[1]),
    ['manual.json', 'second.json', 'browser-restore-view-history.json']);
  assert.equal(await stored(localKey), localState, '本机导入与批次存储保持原样');
  assert.deepEqual(await Promise.all(watchedFiles.map(path => readFile(path))), watchedBytes);
  assert.deepEqual(await Promise.all(sources.map(path => readFile(path))), originalBytes);
  assert.deepEqual(await readFile(manualFile), manualBytes);
  assert.deepEqual(await readFile(backupFile), backupBytes);
  assert.deepEqual(errors, []);
  console.log('离线历史回归 PASS · 筛选导出、回读、选择性恢复、按批次撤销与刷新');
} finally {
  try {
    await browser?.close();
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}
