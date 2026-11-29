import {createHash, randomUUID} from 'node:crypto';
import {readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {stripVTControlCharacters} from 'node:util';
import {escapeHtml} from './browser-report-html.mjs';
import {browserScenarioCases, compareScenario, orderedBrowserScenarios, parseBrowserReport} from './compare-browser-reports.mjs';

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
    let scenarios;
    try {
      scenarios = orderedBrowserScenarios(report).map(({game, scene, title, status, duration_ms, error}) =>
        ({game, scene, title, status, duration_ms, error: error === null ? null : stripVTControlCharacters(error)}));
    } catch {
      // Preserve a history entry even when its scenario details cannot be compared.
      scenarios = null;
    }
    const candidate = stem + '.comparison.json';
    const comparison = files.has(candidate) ? await readJson(join(directory, candidate)) : null;
    const valid = matchesReport(comparison, report, name);
    rows.push({name, html, report, timestamp, scenarios, comparison: valid ? comparison : null, comparisonFile: candidate});
  }
  return rows.sort((a, b) => b.timestamp - a.timestamp || a.name.localeCompare(b.name));
}

const pageScript = `
const fields = document.querySelectorAll('#history-filters select');
const rows = document.querySelectorAll('#history-records tr');
const resultCount = document.getElementById('visible-count');
function filterRows() {
  let visible = 0;
  for (const row of rows) {
    row.hidden = Array.from(fields).some(field => field.value && row.dataset[field.name] !== field.value);
    if (!row.hidden) visible++;
  }
  resultCount.textContent = visible === 0 ? '没有符合条件的记录' : '显示 ' + visible + ' / ' + rows.length + ' 次验收';
}
for (const field of fields) field.addEventListener('change', filterRows);
document.getElementById('reset-filters').addEventListener('click', () => {
  for (const field of fields) field.value = '';
  filterRows();
});
const browserScenarioCases = ${JSON.stringify(browserScenarioCases)};
${parseBrowserReport.toString()}
${orderedBrowserScenarios.toString()}
${compareScenario.toString()}

const form = document.getElementById('report-compare');
const output = document.getElementById('comparison-results');
const comparisonStatus = document.getElementById('comparison-status');
const differenceRows = output.querySelector('tbody');
const exportButtons = document.getElementById('comparison-export');
let selectedComparison;
const importedReports = new Map();
const fingerprints = new Map();
let nextImportId = 1;
const storageKey = "game-design/browser-imports/v1:" + location.pathname;
const ms = value => value === null ? '未测' : value + ' ms';
const displayError = error => error.replace(new RegExp(String.fromCharCode(27, 92, 91) + '[0-?]*[ -/]*[@-~]', 'g'), '');

function resetComparison() {
  selectedComparison = null;
  exportButtons.hidden = true;
  output.hidden = true;
  differenceRows.replaceChildren();
  comparisonStatus.textContent = '';
}
function download(contents, type, filename) {
  const url = URL.createObjectURL(new Blob([contents], {type}));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.getElementById('export-json').addEventListener('click', () => {
  if (selectedComparison) download(JSON.stringify(selectedComparison, null, 2) + String.fromCharCode(10), 'application/json;charset=utf-8', 'browser-comparison.json');
});
function createReportDocument(title) {
  const doc = document.implementation.createHTMLDocument(title);
  doc.documentElement.lang = 'zh-CN';
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.prepend(charset);
  doc.head.append(document.querySelector('meta[name=viewport]').cloneNode(), document.querySelector('style').cloneNode(true));
  const main = doc.body.appendChild(doc.createElement('main'));
  addText(main, 'h1', title);
  return {doc, main};
}

function addText(parent, tag, value) {
  parent.appendChild(parent.ownerDocument.createElement(tag)).textContent = value;
}

function downloadReportDocument(doc, filename) {
  download('<!doctype html>' + String.fromCharCode(10) + doc.documentElement.outerHTML, 'text/html;charset=utf-8', filename);
}

document.getElementById('export-html').addEventListener('click', () => {
  if (!selectedComparison) return;
  const {doc, main} = createReportDocument('浏览器验收报告对比');
  const {baseline, current} = selectedComparison;
  addText(main, 'p', '基线：' + baseline.path + ' (' + baseline.status + ')');
  addText(main, 'p', '当前：' + current.path + ' (' + current.status + ')');
  addText(main, 'p', comparisonStatus.textContent);
  main.append(output.cloneNode(true));
  downloadReportDocument(doc, 'browser-comparison.html');
});

const importStatus = document.getElementById('import-status');
function prepareImportedReport(name, report) {
  if (typeof name !== 'string' || !name) throw new Error('报告文件名无效');
  const scenarios = orderedBrowserScenarios(report).map(({game, scene, title, status, duration_ms, error}) =>
    ({game, scene, title, status, duration_ms, error}));
  const saved = {
    schema_version: 1,
    status: report.status,
    started_at: typeof report.started_at === 'string' ? report.started_at : null,
    results: scenarios.map(({game, scene, status, duration_ms, error}) => ({game, scene, status, duration_ms, error})),
  };
  return {info: {path: name, status: saved.status}, scenarios, saved, fingerprint: JSON.stringify(saved)};
}

function addImportedReport(entry) {
  const {info, fingerprint} = entry;
  const existing = fingerprints.get(fingerprint);
  if (existing) return {value: existing, duplicate: true};

  const index = nextImportId++;
  const value = 'local-' + index;
  importedReports.set(value, entry);
  fingerprints.set(fingerprint, value);
  for (const choice of [form.elements.before, form.elements.after]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = info.path + '（本地导入 ' + index + '）';
    choice.add(option);
  }
  return {value, duplicate: false};
}

const importList = document.getElementById('imported-reports');
const clearImports = document.getElementById('clear-imports');
const backupImports = document.getElementById('backup-imports');
const restoreBackup = document.getElementById('restore-backup');
const undoRestore = document.getElementById('undo-restore');
const restoreBatches = document.getElementById('restore-batches');
let restoreHistory = [];

function readImportState() {
  const state = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
  if (Array.isArray(state)) return {entries: state, restores: []};
  if (!Array.isArray(state?.entries)) throw new Error('导入存储格式无效');
  if (state.restores !== undefined && !Array.isArray(state.restores)) throw new Error('恢复历史存储格式无效');
  return {entries: state.entries, restores: state.restores ?? (state.restore ? [state.restore] : [])};
}

const readImports = () => readImportState().entries;
const writeImportState = state => localStorage.setItem(storageKey, JSON.stringify(state));
const selectedRestore = () => restoreHistory.find(batch => batch.id === restoreBatches.value);
const undoValues = batch => batch && batch.undone_count === null
  ? Array.from(importedReports).filter(([, entry]) => entry.restoreId === batch.id).map(([value]) => value)
  : [];

function persistImports(entries, restore = null) {
  try {
    const state = readImportState();
    const known = new Set(state.entries.map(entry => JSON.stringify(entry.report)));
    const inserted = [];
    for (const entry of entries) {
      if (known.has(entry.fingerprint)) continue;
      known.add(entry.fingerprint);
      const record = {name: entry.info.path, report: entry.saved};
      if (restore) record.restore_id = restore.id;
      state.entries.push(record);
      inserted.push(entry);
    }
    if (restore) state.restores.push(restore);
    writeImportState(state);
    if (restore) {
      restoreHistory = state.restores;
      for (const entry of inserted) entry.restoreId = restore.id;
    }
    return '，已保存在本浏览器';
  } catch {
    return '，无法保存，仅在当前页面可用';
  }
}

function removeImports(values, {all = false, undoId = null} = {}) {
  const removed = values.map(value => importedReports.get(value));
  const removedFingerprints = new Set(removed.map(item => item.fingerprint));
  try {
    const state = readImportState();
    const batch = undoId && state.restores.find(item => item.id === undoId);
    if (undoId && (!batch || batch.undone_count !== null)) {
      importStatus.textContent = '所选批次已变更，请刷新后再试';
      return false;
    }
    const originalCount = state.entries.length;
    state.entries = all ? [] : state.entries.filter(entry =>
      (undoId && entry.restore_id !== undoId) || !removedFingerprints.has(JSON.stringify(entry.report)));
    if (batch) {
      batch.undone_count = originalCount - state.entries.length;
      batch.undone_at = new Date().toISOString();
    }
    writeImportState(state);
    if (batch) restoreHistory = state.restores;
  } catch {
    importStatus.textContent = '无法更新本地存储，导入记录已保留';
    return false;
  }

  for (const choice of [form.elements.before, form.elements.after]) {
    if (values.includes(choice.value)) {
      choice.value = '';
      resetComparison();
    }
    for (const option of [...choice.options]) if (values.includes(option.value)) option.remove();
  }
  for (const value of values) {
    fingerprints.delete(importedReports.get(value).fingerprint);
    importedReports.delete(value);
  }
  renderImports();
  renderRestorePreview();
  importStatus.textContent = '已移除 ' + values.length + ' 份本地导入记录';
  return true;
}

function renderImports() {
  importList.replaceChildren();
  for (const [value, {info}] of importedReports) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = info.path + ' · ' + info.status;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '移除';
    button.setAttribute('aria-label', '移除 ' + info.path);
    button.addEventListener('click', () => removeImports([value]));
    item.append(label, button);
    importList.append(item);
  }
  clearImports.disabled = backupImports.disabled = !importedReports.size;
  undoRestore.disabled = !undoValues(selectedRestore()).length;
  document.getElementById('imports-empty').hidden = Boolean(importedReports.size);
}

backupImports.addEventListener('click', () => {
  const reports = Array.from(importedReports.values(), ({info, saved}) => ({name: info.path, report: saved}));
  const backup = {schema_version: 1, kind: 'browser-report-import-backup', reports};
  download(JSON.stringify(backup, null, 2) + String.fromCharCode(10), 'application/json;charset=utf-8', 'browser-import-backup.json');
});
const preview = document.getElementById('restore-preview');
const previewItems = document.getElementById('restore-preview-items');
const previewSummary = document.getElementById('restore-preview-summary');
const confirmRestore = document.getElementById('confirm-restore');
const restoreSearch = document.getElementById('restore-search');
const restoreStatus = document.getElementById('restore-status');
const restoreDuplicates = document.getElementById('restore-duplicates');
const selectVisible = document.getElementById('select-visible-restores');
const clearVisible = document.getElementById('clear-visible-restores');
const restoreSelection = document.getElementById('restore-selection');
let pendingRestore = null;

function closeRestorePreview() {
  pendingRestore = null;
  previewItems.replaceChildren();
  preview.hidden = true;
  restoreSearch.value = restoreStatus.value = restoreDuplicates.value = '';
  confirmRestore.disabled = true;
}

function checkedItems() {
  return Array.from(previewItems.querySelectorAll('input:checked:not(:disabled)'),
    checkbox => pendingRestore[Number(checkbox.value)]);
}

function visibleRecoverable() {
  return [...previewItems.querySelectorAll('li:not([hidden]) input:not(:disabled)')];
}

function syncRestoreSelection() {
  const visible = visibleRecoverable();
  const selected = checkedItems().length;
  selectVisible.disabled = !visible.some(checkbox => !checkbox.checked);
  clearVisible.disabled = !visible.some(checkbox => checkbox.checked);
  confirmRestore.disabled = !selected;
  restoreSelection.textContent = '显示 ' + previewItems.querySelectorAll('li:not([hidden])').length
    + ' / ' + pendingRestore.length + ' 项，已勾选 ' + selected + ' 项';
}

function filterRestorePreview() {
  if (!pendingRestore) return;
  const query = restoreSearch.value.trim().toLowerCase();
  for (const item of previewItems.children) {
    const checkbox = item.querySelector('input');
    const entry = pendingRestore[Number(checkbox.value)];
    const repetition = checkbox.disabled ? 'yes' : 'no';
    item.hidden = !entry.info.path.toLowerCase().includes(query)
      || (restoreStatus.value && restoreStatus.value !== entry.info.status)
      || (restoreDuplicates.value && restoreDuplicates.value !== repetition);
  }
  syncRestoreSelection();
}

function renderRestorePreview() {
  if (!pendingRestore) return;
  const checked = new Set(checkedItems().map(entry => entry.fingerprint));
  previewItems.replaceChildren();
  const seen = new Set(fingerprints.keys());
  try {
    for (const entry of readImports()) seen.add(JSON.stringify(entry.report));
  } catch {
    // Imports can still be compared in the current page if browser storage is blocked.
  }
  let duplicates = 0;
  for (const [index, entry] of pendingRestore.entries()) {
    const duplicate = seen.has(entry.fingerprint);
    seen.add(entry.fingerprint);
    if (duplicate) duplicates++;
    const item = document.createElement('li');
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = String(index);
    checkbox.disabled = duplicate;
    checkbox.checked = !duplicate && checked.has(entry.fingerprint);
    const description = document.createElement('span');
    description.textContent = entry.info.path + ' · ' + entry.info.status + (duplicate ? ' · 重复（跳过）' : ' · 可恢复');
    label.append(checkbox, description);
    item.append(label);
    previewItems.append(item);
  }
  previewSummary.textContent = (pendingRestore.length - duplicates) + ' 项可恢复，' + duplicates + ' 项重复';
  filterRestorePreview();
  preview.hidden = false;
}

previewItems.addEventListener('change', syncRestoreSelection);
restoreSearch.addEventListener('input', filterRestorePreview);
restoreStatus.addEventListener('change', filterRestorePreview);
restoreDuplicates.addEventListener('change', filterRestorePreview);
for (const [button, checked] of [[selectVisible, true], [clearVisible, false]]) {
  button.addEventListener('click', () => {
    for (const checkbox of visibleRecoverable()) checkbox.checked = checked;
    syncRestoreSelection();
  });
}
document.getElementById('cancel-restore').addEventListener('click', closeRestorePreview);
function showRestoreResult() {
  const result = document.getElementById('restore-result');
  const batch = selectedRestore();
  result.hidden = !batch;
  undoRestore.disabled = !undoValues(batch).length;
  if (!batch) return;
  const {restored, skipped, undone_count, undone_at} = batch;
  for (const [id, names] of [['restore-added', restored], ['restore-skipped', skipped]]) {
    const list = document.getElementById(id);
    list.replaceChildren();
    for (const text of names.length ? names : ['无']) {
      const item = document.createElement('li');
      item.textContent = text;
      list.append(item);
    }
  }
  document.getElementById('restore-undo-status').textContent = undone_count === null
    ? '' : '已撤销该批次，移除 ' + undone_count + ' 份新增报告' + (undone_at ? ' · ' + undone_at : '');
}

const restoreHistoryPanel = document.getElementById('restore-history');
const batchSearch = document.getElementById('batch-search');
const batchFrom = document.getElementById('batch-date-from');
const batchTo = document.getElementById('batch-date-to');
const batchUndoStatus = document.getElementById('batch-undo-filter');
const batchFilterStatus = document.getElementById('batch-filter-status');

function filteredRestoreHistory() {
  const filters = {
    report_name: batchSearch.value.trim(),
    date_from_utc: batchFrom.value,
    date_to_utc: batchTo.value,
    undo_status: batchUndoStatus.value,
  };
  const batches = restoreHistory.map((batch, index) => ({...batch, number: index + 1}))
    .sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0) || b.number - a.number);
  return {filters, ...filterRestoreBatches(batches, filters)};
}

function filterRestoreBatches(records, filters) {
  const {report_name, date_from_utc: from, date_to_utc: to, undo_status: undo} = filters;
  const invalidRange = Boolean(from && to && from > to);
  const query = report_name.toLowerCase();
  const batches = invalidRange ? [] : records.filter(batch => {
    const names = [...batch.restored, ...batch.skipped.map(item => typeof item === 'string'
      ? item.replace(/ · (重复|未勾选)$/, '') : item.name)];
    const timestamp = Date.parse(batch.started_at);
    const date = Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : '';
    const undoStatus = batch.undone_count === null ? 'pending' : 'undone';
    return (!query || names.some(name => name.toLowerCase().includes(query)))
      && (!(from || to) || Boolean(date && (!from || date >= from) && (!to || date <= to)))
      && (!undo || undo === undoStatus);
  });
  return {invalidRange, batches};
}

function renderRestoreHistory(preferredId = restoreBatches.value) {
  restoreHistoryPanel.hidden = !restoreHistory.length;
  restoreBatches.replaceChildren();
  const {batches, invalidRange} = filteredRestoreHistory();
  for (const batch of batches) {
    const option = document.createElement('option');
    option.value = batch.id;
    option.textContent = batch.number + ' · ' + (batch.started_at || '旧版恢复记录')
      + ' · 恢复 ' + batch.restored.length + ' 份' + (batch.undone_count === null ? '' : ' · 已撤销');
    restoreBatches.add(option);
  }
  if (batches.some(batch => batch.id === preferredId)) restoreBatches.value = preferredId;
  const visible = batches.length;
  restoreBatches.disabled = !visible;
  batchFilterStatus.textContent = invalidRange ? '开始日期不能晚于结束日期'
    : visible ? '显示 ' + visible + ' / ' + restoreHistory.length + ' 批' : '没有符合条件的批次';
  showRestoreResult();
}

function restoreHistoryExport() {
  const {filters, invalidRange, batches} = filteredRestoreHistory();
  return {
    schema_version: 1,
    kind: 'browser-report-restore-history',
    filters,
    invalid_date_range: invalidRange,
    total_batches: restoreHistory.length,
    matched_batches: batches.length,
    batches,
  };
}

document.getElementById('export-batches-json').addEventListener('click', () => {
  download(JSON.stringify(restoreHistoryExport(), null, 2) + String.fromCharCode(10),
    'application/json;charset=utf-8', 'browser-restore-history.json');
});
document.getElementById('export-batches-html').addEventListener('click', () => {
  downloadRestoreHistoryHtml(restoreHistoryExport(), '备份恢复历史', 'browser-restore-history.html');
});

function downloadRestoreHistoryHtml(report, title, filename, searchLabel = '报告名', itemLabel = '新增报告') {
  const {doc, main} = createReportDocument(title);
  const {report_name, date_from_utc, date_to_utc, undo_status} = report.filters;
  addText(main, 'p', searchLabel + ' ' + (report_name || '全部') + ' · UTC 日期 '
    + (date_from_utc || '不限') + ' 至 ' + (date_to_utc || '不限') + ' · 撤销状态 '
    + ({pending: '未撤销', undone: '已撤销'}[undo_status] || '全部'));
  addText(main, 'p', '导出 ' + report.matched_batches + ' / ' + report.total_batches + ' 批');
  if (report.invalid_date_range) addText(main, 'p', '开始日期不能晚于结束日期');
  else if (!report.batches.length) addText(main, 'p', '没有符合条件的批次');
  for (const batch of report.batches) {
    const section = main.appendChild(doc.createElement('section'));
    section.className = 'restore-export-batch';
    addText(section, 'h2', restoreBatchTitle(batch));
    appendRestoreBatchDetails(section, batch, itemLabel);
  }
  downloadReportDocument(doc, filename);
}

function restoreBatchTitle(batch) {
  return '批次 ' + batch.number + ' · ' + (batch.started_at || '旧版恢复记录');
}

function appendRestoreBatchDetails(section, batch, itemLabel = '新增报告') {
  const doc = section.ownerDocument;
  const skipped = batch.skipped.map(item => typeof item === 'string' ? item : item.name + ' · ' + item.reason);
  for (const [label, names] of [['已恢复', batch.restored], ['已跳过', skipped]]) {
    addText(section, 'h3', label + ' ' + names.length + ' 份');
    const list = section.appendChild(doc.createElement('ul'));
    for (const item of names.length ? names : ['无']) addText(list, 'li', item);
  }
  addText(section, 'h3', '撤销明细');
  addText(section, 'p', batch.undone_count === null ? '未撤销' : '已撤销 · 移除 '
    + batch.undone_count + ' 份' + itemLabel + (batch.undone_at ? ' · ' + batch.undone_at : ''));
}

const historyFile = document.getElementById('restore-history-file');
const historyFileStatus = document.getElementById('restore-history-file-status');
const historyViewer = document.getElementById('restore-history-viewer');
const historyViewerFilters = document.getElementById('restore-history-viewer-filters');
const historyViewerResults = document.getElementById('restore-history-viewer-results');
const historyViewerKey = 'game-design/browser-restore-history-view/v1:' + location.pathname;
const historyViewChoice = document.getElementById('restore-history-view-choice');
const historyViewBackup = document.getElementById('backup-restore-history-views');
const historyViewRestore = document.getElementById('restore-history-view-backup');
const historyViewBackupKind = 'browser-report-restore-view-backup';
const historyViewExportKind = 'browser-report-restore-view-history';
const historyViewPreview = document.getElementById('restore-view-preview');
const historyViewPreviewItems = document.getElementById('restore-view-preview-items');
const historyViewConfirm = document.getElementById('confirm-restore-views');
const historyViewPreviewSearch = document.getElementById('restore-view-preview-search');
const historyViewPreviewDuplicates = document.getElementById('restore-view-preview-duplicates');
const historyViewSelectVisible = document.getElementById('select-visible-restore-views');
const historyViewClearVisible = document.getElementById('clear-visible-restore-views');
const historyViewRestoreResult = document.getElementById('restore-view-result');
const historyViewUndo = document.getElementById('undo-restore-views');
const historyViewRestoreChoice = document.getElementById('restore-view-batch-choice');
const historyViewBatchFilters = document.getElementById('restore-view-batch-filters');
let historyViewRestores = [];
let pendingHistoryViews = null;
let historyViews = [];
let historyView = null;

function validViewedBatches(batches, kind) {
  const validSkipped = kind === historyViewExportKind
    ? item => typeof item?.name === 'string' && ['重复', '未勾选'].includes(item.reason)
    : item => typeof item === 'string';
  return Array.isArray(batches) && batches.every(batch => Number.isSafeInteger(batch?.number)
    && batch.number > 0
    && (batch.started_at === undefined || typeof batch.started_at === 'string')
    && (batch.undone_at === undefined || typeof batch.undone_at === 'string')
    && Array.isArray(batch.restored) && batch.restored.every(name => typeof name === 'string')
    && Array.isArray(batch.skipped) && batch.skipped.every(validSkipped)
    && (batch.undone_count === null || Number.isSafeInteger(batch.undone_count) && batch.undone_count >= 0));
}

function validHistoryView(view) {
  return typeof view?.name === 'string' && (view.kind === undefined || view.kind === historyViewExportKind)
    && validViewedBatches(view.batches, view.kind);
}

function showHistoryView(view) {
  historyView = view;
  historyViewChoice.replaceChildren();
  for (const [index, entry] of historyViews.entries()) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = (index + 1) + ' · ' + entry.name;
    historyViewChoice.add(option);
  }
  historyViewerFilters.reset();
  historyViewer.hidden = !view;
  historyViewBackup.disabled = !historyViews.length;
  if (!view) {
    historyViewerResults.replaceChildren();
    return;
  }
  historyViewChoice.value = String(historyViews.indexOf(view));
  for (const field of historyViewerFilters.elements) {
    const value = view.filters?.[field.name];
    if (typeof value === 'string') field.value = value;
  }
  renderViewedBatches();
}

function writeHistoryViews(views, selected, restores = historyViewRestores) {
  if (!views.length && !restores.length) localStorage.removeItem(historyViewerKey);
  else localStorage.setItem(historyViewerKey, JSON.stringify({views, selected: views.indexOf(selected), restores}));
}

function saveHistoryViews(message) {
  try {
    writeHistoryViews(historyViews, historyView);
    if (message) historyFileStatus.textContent = message;
  } catch {
    historyFileStatus.textContent = [message, '浏览器无法保存查看记录，刷新后可能丢失本次更改'].filter(Boolean).join(' · ');
  }
}

function historyViewFingerprint({kind, batches}) {
  const contents = batches.map(batch => [
    batch.id, batch.number, batch.started_at, batch.restored,
    batch.skipped.map(item => typeof item === 'string' ? item : [item.name, item.reason]),
    batch.undone_count, batch.undone_at,
  ]);
  return JSON.stringify([kind, contents]);
}

function renderViewedBatches() {
  const filters = Object.fromEntries(new FormData(historyViewerFilters));
  filters.report_name = filters.report_name.trim();
  const {batches, invalidRange} = filterRestoreBatches(historyView.batches, filters);
  document.getElementById('restore-history-viewer-count').textContent = invalidRange
    ? '开始日期不能晚于结束日期'
    : '显示 ' + batches.length + ' / ' + historyView.batches.length + ' 批';
  historyViewerResults.replaceChildren();
  for (const batch of batches) {
    const details = historyViewerResults.appendChild(document.createElement('details'));
    details.className = 'restore-export-batch';
    addText(details, 'summary', restoreBatchTitle(batch) + (batch.undone_count === null ? ' · 未撤销' : ' · 已撤销'));
    const itemLabel = historyView.kind === historyViewExportKind ? '只读查看记录' : '新增报告';
    appendRestoreBatchDetails(details, batch, itemLabel);
  }
}

historyViewerFilters.addEventListener('input', () => {
  if (!historyView) return;
  historyView.filters = Object.fromEntries(new FormData(historyViewerFilters));
  renderViewedBatches();
  saveHistoryViews();
});
historyViewerFilters.addEventListener('submit', event => event.preventDefault());
historyViewChoice.addEventListener('change', () => {
  showHistoryView(historyViews[Number(historyViewChoice.value)]);
  saveHistoryViews('正在查看 ' + historyView.name);
});
historyFile.addEventListener('change', async () => {
  const files = [...historyFile.files];
  if (!files.length) return;
  const results = await Promise.all(files.map(async file => {
    try {
      const report = JSON.parse(await file.text());
      if (!['browser-report-restore-history', historyViewExportKind].includes(report?.kind)
        || report.schema_version !== 1 || !validViewedBatches(report.batches, report.kind)) {
        throw new Error('需要版本 1 的恢复历史导出文件');
      }
      const kind = report.kind === historyViewExportKind ? report.kind : undefined;
      return {name: file.name, batches: report.batches, kind};
    } catch {
      return {name: file.name};
    }
  }));
  if (historyFile.files[0] !== files[0]) return;
  historyFile.value = '';

  const invalid = results.filter(view => !view.batches);
  const {added, duplicates, selected} = mergeHistoryViews(results.filter(view => view.batches));
  const messages = historyViewMessages('已导入', added, duplicates);
  if (invalid.length) messages.push('无法打开 ' + invalid.map(view => view.name).join('、') + '，请选择版本 1 的恢复历史 JSON');
  if (pendingHistoryViews) renderHistoryViewPreview();
  if (selected) saveHistoryViews(messages.join(' · '));
  else historyFileStatus.textContent = messages.join(' · ');
});

function mergeHistoryViews(views) {
  const known = new Map(historyViews.map(view => [historyViewFingerprint(view), view]));
  let selected;
  let added = 0;
  let duplicates = 0;
  for (const view of views) {
    const fingerprint = historyViewFingerprint(view);
    const existing = known.get(fingerprint);
    if (existing) {
      duplicates++;
      selected ??= existing;
      continue;
    }
    known.set(fingerprint, view);
    historyViews.push(view);
    added++;
    selected = view;
  }
  if (selected) showHistoryView(selected);
  return {added, duplicates, selected};
}

function historyViewMessages(action, added, duplicates) {
  const messages = [];
  if (added) messages.push(action + ' ' + added + ' 份');
  if (duplicates) messages.push('已跳过 ' + duplicates + ' 份重复记录');
  return messages;
}

historyViewBackup.addEventListener('click', () => {
  const views = historyViews.map(({name, batches, filters = {}, kind}) => ({name, batches, filters, kind}));
  const backup = {schema_version: 1, kind: historyViewBackupKind, views};
  download(JSON.stringify(backup, null, 2) + String.fromCharCode(10),
    'application/json;charset=utf-8', 'browser-restore-history-views-backup.json');
});

function closeHistoryViewPreview() {
  pendingHistoryViews = null;
  historyViewPreviewSearch.value = historyViewPreviewDuplicates.value = '';
  historyViewPreview.hidden = true;
  historyViewPreviewItems.replaceChildren();
  historyViewConfirm.disabled = true;
}

function renderHistoryViewPreview() {
  const checked = new Set([...historyViewPreviewItems.querySelectorAll('input:checked')].map(input => input.value));
  const known = new Set(historyViews.map(view => historyViewFingerprint(view)));
  let recoverable = 0;
  historyViewPreviewItems.replaceChildren();
  for (const [index, view] of pendingHistoryViews.entries()) {
    const fingerprint = historyViewFingerprint(view);
    const duplicate = known.has(fingerprint);
    known.add(fingerprint);
    if (!duplicate) recoverable++;

    const item = historyViewPreviewItems.appendChild(document.createElement('li'));
    const label = item.appendChild(document.createElement('label'));
    const input = label.appendChild(document.createElement('input'));
    input.type = 'checkbox';
    input.value = String(index);
    input.disabled = duplicate;
    input.checked = !duplicate && checked.has(input.value);
    addText(label, 'span', view.name + (duplicate ? ' · 重复' : ' · 可恢复'));

    const {report_name, date_from_utc, date_to_utc, undo_status} = view.filters;
    const undo = undo_status === 'pending' ? '未撤销' : undo_status === 'undone' ? '已撤销' : '全部';
    addText(item, 'small', '报告名 ' + (report_name || '全部') + ' · UTC 日期 '
      + (date_from_utc || '不限') + ' 至 ' + (date_to_utc || '不限') + ' · 撤销状态 ' + undo);
  }
  document.getElementById('restore-view-preview-summary').textContent = '可恢复 ' + recoverable + ' 份 · 重复 '
    + (pendingHistoryViews.length - recoverable) + ' 份';
  filterHistoryViewPreview();
  historyViewPreview.hidden = false;
}

function visibleHistoryViewCheckboxes() {
  return [...historyViewPreviewItems.querySelectorAll('li:not([hidden]) input:not(:disabled)')];
}

function syncHistoryViewSelection() {
  const visible = visibleHistoryViewCheckboxes();
  const selected = historyViewPreviewItems.querySelectorAll('input:checked:not(:disabled)').length;
  historyViewSelectVisible.disabled = !visible.some(input => !input.checked);
  historyViewClearVisible.disabled = !visible.some(input => input.checked);
  historyViewConfirm.disabled = !selected;
  document.getElementById('restore-view-preview-selection').textContent = '显示 '
    + historyViewPreviewItems.querySelectorAll('li:not([hidden])').length
    + ' / ' + pendingHistoryViews.length + ' 份 · 已勾选 ' + selected + ' 份';
}

function filterHistoryViewPreview() {
  if (!pendingHistoryViews) return;
  const query = historyViewPreviewSearch.value.trim().toLowerCase();
  const status = historyViewPreviewDuplicates.value;
  for (const item of historyViewPreviewItems.children) {
    const input = item.querySelector('input');
    const view = pendingHistoryViews[Number(input.value)];
    item.hidden = !view.name.toLowerCase().includes(query)
      || (status !== '' && input.disabled !== (status === 'yes'));
  }
  syncHistoryViewSelection();
}

historyViewPreviewSearch.addEventListener('input', filterHistoryViewPreview);
historyViewPreviewDuplicates.addEventListener('change', filterHistoryViewPreview);
historyViewPreviewItems.addEventListener('change', syncHistoryViewSelection);
for (const [button, checked] of [[historyViewSelectVisible, true], [historyViewClearVisible, false]]) {
  button.addEventListener('click', () => {
    for (const input of visibleHistoryViewCheckboxes()) input.checked = checked;
    syncHistoryViewSelection();
  });
}

function selectedHistoryViewRestore() {
  return historyViewRestores.find(batch => batch.id === historyViewRestoreChoice.value);
}

function filteredHistoryViewRestores() {
  const filters = Object.fromEntries(new FormData(historyViewBatchFilters));
  filters.report_name = filters.report_name.trim();
  const ordered = historyViewRestores.map((batch, index) => {
    const timestamp = Date.parse(batch.started_at);
    return {...batch, number: index + 1, timestamp: Number.isFinite(timestamp) ? timestamp : -Infinity};
  }).sort((a, b) => b.timestamp - a.timestamp || b.number - a.number);
  const {batches, invalidRange} = filterRestoreBatches(ordered, filters);
  return {filters, invalidRange, batches: batches.map(({timestamp, ...batch}) => batch)};
}

function historyViewRestoreExport() {
  const {filters, invalidRange, batches} = filteredHistoryViewRestores();
  return {
    schema_version: 1,
    kind: historyViewExportKind,
    filters,
    invalid_date_range: invalidRange,
    total_batches: historyViewRestores.length,
    matched_batches: batches.length,
    batches,
  };
}

document.getElementById('export-restore-view-batches-json').addEventListener('click', () => {
  download(JSON.stringify(historyViewRestoreExport(), null, 2) + String.fromCharCode(10),
    'application/json;charset=utf-8', 'browser-restore-view-history.json');
});
document.getElementById('export-restore-view-batches-html').addEventListener('click', () => {
  downloadRestoreHistoryHtml(historyViewRestoreExport(), '查看记录恢复历史', 'browser-restore-view-history.html',
    '记录名', '只读查看记录');
});

function renderHistoryViewRestoreHistory(preferredId = historyViewRestoreChoice.value) {
  historyViewRestoreResult.hidden = !historyViewRestores.length;
  historyViewRestoreChoice.replaceChildren();
  const {batches, invalidRange} = filteredHistoryViewRestores();
  for (const batch of batches) {
    const option = document.createElement('option');
    option.value = batch.id;
    option.textContent = batch.number + ' · ' + (batch.started_at || '旧版恢复记录')
      + ' · 恢复 ' + batch.restored.length + ' 份' + (batch.undone_count === null ? '' : ' · 已撤销');
    historyViewRestoreChoice.add(option);
  }
  if (batches.some(batch => batch.id === preferredId)) historyViewRestoreChoice.value = preferredId;
  historyViewRestoreChoice.disabled = !batches.length;
  document.getElementById('restore-view-batch-filter-status').textContent = invalidRange ? '开始日期不能晚于结束日期'
    : batches.length ? '显示 ' + batches.length + ' / ' + historyViewRestores.length + ' 批' : '没有符合条件的批次';
  renderHistoryViewRestoreResult();
}

function renderHistoryViewRestoreResult() {
  const result = selectedHistoryViewRestore();
  document.getElementById('restore-view-batch-details').hidden = !result;
  if (!result) {
    historyViewUndo.disabled = true;
    return;
  }
  const {id, restored, skipped, undone_count} = result;
  const groups = [
    ['restore-view-result-added', restored],
    ['restore-view-result-skipped', skipped.map(({name, reason}) => name + ' · ' + reason)],
  ];
  for (const [listId, names] of groups) {
    const list = document.getElementById(listId);
    list.replaceChildren();
    for (const name of names.length ? names : ['无']) addText(list, 'li', name);
  }
  historyViewUndo.disabled = undone_count !== null || !historyViews.some(view => view.restore_id === id);
  document.getElementById('restore-view-undo-status').textContent = undone_count === null
    ? '未撤销' : '已撤销，移除 ' + undone_count + ' 份只读查看记录'
      + (result.undone_at ? ' · ' + result.undone_at : '');
}

historyViewRestoreChoice.addEventListener('change', renderHistoryViewRestoreResult);
historyViewBatchFilters.addEventListener('input', () => renderHistoryViewRestoreHistory());
historyViewBatchFilters.addEventListener('submit', event => event.preventDefault());
document.getElementById('clear-restore-view-batch-filters').addEventListener('click', () => {
  historyViewBatchFilters.reset();
  renderHistoryViewRestoreHistory();
});

historyViewConfirm.addEventListener('click', () => {
  if (!pendingHistoryViews) return;
  const result = {id: crypto.randomUUID(), started_at: new Date().toISOString(), restored: [], skipped: [], undone_count: null};
  const added = [];
  for (const input of historyViewPreviewItems.querySelectorAll('input')) {
    const {name, batches, filters, kind} = pendingHistoryViews[Number(input.value)];
    if (input.disabled || !input.checked) {
      result.skipped.push({name, reason: input.disabled ? '重复' : '未勾选'});
    } else {
      result.restored.push(name);
      added.push({name, batches, filters, kind, restore_id: result.id});
    }
  }
  if (!added.length) return;
  const views = [...historyViews, ...added];
  const selected = added.at(-1);
  const restores = [...historyViewRestores, result];
  try {
    writeHistoryViews(views, selected, restores);
  } catch {
    historyFileStatus.textContent = '浏览器无法保存恢复结果，可重试';
    return;
  }
  historyViewRestores = restores;
  historyViews = views;
  showHistoryView(selected);
  closeHistoryViewPreview();
  renderHistoryViewRestoreHistory(result.id);
  historyFileStatus.textContent = '已恢复 ' + added.length + ' 份 · 跳过 ' + result.skipped.length + ' 份';
  (historyViewUndo.disabled ? historyViewBatchFilters.elements.report_name : historyViewUndo).focus();
});

historyViewUndo.addEventListener('click', () => {
  const batch = selectedHistoryViewRestore();
  if (!batch || batch.undone_count !== null) return;
  const views = historyViews.filter(view => view.restore_id !== batch.id);
  const undoneCount = historyViews.length - views.length;
  if (!undoneCount) return;
  const selected = views.includes(historyView) ? historyView : views.at(-1) ?? null;
  const result = {...batch, undone_count: undoneCount, undone_at: new Date().toISOString()};
  const restores = historyViewRestores.map(entry => entry === batch ? result : entry);
  try {
    writeHistoryViews(views, selected, restores);
  } catch {
    historyFileStatus.textContent = '浏览器无法保存撤销结果，可重试';
    return;
  }
  historyViewRestores = restores;
  historyViews = views;
  showHistoryView(selected);
  if (pendingHistoryViews) renderHistoryViewPreview();
  renderHistoryViewRestoreHistory(batch.id);
  historyFileStatus.textContent = '已撤销所选查看记录恢复批次';
  (historyViewRestoreChoice.disabled ? historyViewBatchFilters.elements.report_name : historyViewRestoreChoice).focus();
});

document.getElementById('cancel-restore-views').addEventListener('click', () => {
  closeHistoryViewPreview();
  historyViewRestore.focus();
  historyFileStatus.textContent = '已取消查看记录恢复';
});

historyViewRestore.addEventListener('change', async () => {
  const file = historyViewRestore.files[0];
  if (!file) return;
  closeHistoryViewPreview();
  try {
    const backup = JSON.parse(await file.text());
    if (historyViewRestore.files[0] !== file) return;
    if (backup?.kind !== historyViewBackupKind || backup.schema_version !== 1 || !Array.isArray(backup.views)
      || !backup.views.every(view => validHistoryView(view)
        && view.filters && typeof view.filters === 'object' && !Array.isArray(view.filters)
        && Object.values(view.filters).every(value => typeof value === 'string'))) {
      throw new Error('需要版本 1 的查看记录备份 JSON');
    }
    pendingHistoryViews = backup.views;
    renderHistoryViewPreview();
    historyFileStatus.textContent = '正在预览 ' + file.name;
  } catch (error) {
    if (historyViewRestore.files[0] === file) historyFileStatus.textContent = '无法恢复 ' + file.name + ' · ' + error.message;
  } finally {
    if (historyViewRestore.files[0] === file) historyViewRestore.value = '';
  }
});

document.getElementById('close-restore-history-view').addEventListener('click', () => {
  const index = historyViews.indexOf(historyView);
  const remaining = historyViews.filter(view => view !== historyView);
  const next = remaining[index] ?? remaining.at(-1) ?? null;
  try {
    writeHistoryViews(remaining, next);
  } catch {
    historyFileStatus.textContent = '浏览器无法移除查看记录';
    return;
  }
  historyFileStatus.textContent = '已移除 ' + historyView.name;
  historyViews = remaining;
  showHistoryView(next);
  renderHistoryViewRestoreResult();
  if (pendingHistoryViews) renderHistoryViewPreview();
  (next ? historyViewChoice : historyFile).focus();
});

try {
  const saved = JSON.parse(localStorage.getItem(historyViewerKey));
  if (saved !== null) {
    const views = Array.isArray(saved?.views) ? saved.views : [saved];
    if (!views.every(validHistoryView)) throw new Error();
    historyViews = views;
    const restores = Array.isArray(saved.restores) ? saved.restores : [saved.restore];
    historyViewRestores = restores.filter(result => typeof result?.id === 'string'
      && (result.started_at === undefined || typeof result.started_at === 'string')
      && (result.undone_at === undefined || typeof result.undone_at === 'string')
      && Array.isArray(result.restored) && result.restored.every(name => typeof name === 'string')
      && Array.isArray(result.skipped) && result.skipped.every(item => typeof item?.name === 'string'
        && ['重复', '未勾选'].includes(item.reason))
      && (result.undone_count === null || Number.isSafeInteger(result.undone_count) && result.undone_count >= 0));
    renderHistoryViewRestoreHistory();
    const selected = views[saved.selected] ?? views[0];
    if (selected) {
      showHistoryView(selected);
      historyFileStatus.textContent = '正在查看 ' + selected.name;
    }
  }
} catch {
  historyFileStatus.textContent = '无法读取查看记录，可重新导入 JSON';
}

batchSearch.addEventListener('input', () => renderRestoreHistory());
for (const field of [batchFrom, batchTo, batchUndoStatus]) {
  field.addEventListener('change', () => renderRestoreHistory());
}
document.getElementById('clear-batch-filters').addEventListener('click', () => {
  batchSearch.value = batchFrom.value = batchTo.value = batchUndoStatus.value = '';
  renderRestoreHistory();
});

restoreBatches.addEventListener('change', showRestoreResult);
undoRestore.addEventListener('click', () => {
  const batch = selectedRestore();
  const values = undoValues(batch);
  if (!values.length || !removeImports(values, {undoId: batch.id})) return;
  renderRestoreHistory(batch.id);
});

confirmRestore.addEventListener('click', () => {
  if (!pendingRestore) return;
  const selected = new Set(checkedItems());
  if (!selected.size) return;
  const current = new Set(fingerprints.keys());
  try {
    for (const entry of readImports()) current.add(JSON.stringify(entry.report));
  } catch {
    // Restore still works in the page when local storage is unavailable.
  }
  const restored = [];
  const skipped = [];
  const added = [];
  for (const [index, entry] of pendingRestore.entries()) {
    const name = entry.info.path;
    const duplicate = previewItems.children[index].querySelector('input').disabled || current.has(entry.fingerprint);
    if (duplicate) skipped.push(name + ' · 重复');
    else if (!selected.has(entry)) skipped.push(name + ' · 未勾选');
    else {
      const {value} = addImportedReport(entry);
      current.add(entry.fingerprint);
      added.push(value);
      restored.push(name);
    }
  }
  const batch = {id: crypto.randomUUID(), started_at: new Date().toISOString(), restored, skipped, undone_count: null};
  restoreHistory.push(batch);
  const storageStatus = persistImports(added.map(value => importedReports.get(value)), batch);
  closeRestorePreview();
  renderImports();
  renderRestoreHistory(batch.id);
  importStatus.textContent = '已恢复 ' + restored.length + ' 份，跳过 ' + skipped.length + ' 份' + storageStatus;
});

restoreBackup.addEventListener('change', async () => {
  const file = restoreBackup.files[0];
  closeRestorePreview();
  if (!file) return;
  try {
    const backup = JSON.parse(await file.text());
    if (restoreBackup.files[0] !== file) return;
    if (backup?.kind !== 'browser-report-import-backup' || backup.schema_version !== 1 || !Array.isArray(backup.reports)) {
      throw new Error('需要版本 1 的导入记录备份');
    }
    pendingRestore = backup.reports.map(entry => prepareImportedReport(entry?.name, entry?.report));
    renderRestorePreview();
    importStatus.textContent = '已预览 ' + file.name + '，勾选后确认恢复';
  } catch (error) {
    if (restoreBackup.files[0] === file) importStatus.textContent = '无法预览备份：' + error.message;
  } finally {
    if (restoreBackup.files[0] === file) restoreBackup.value = '';
  }
});
clearImports.addEventListener('click', () => {
  if (importedReports.size) removeImports([...importedReports.keys()], {all: true});
});
try {
  const state = readImportState();
  for (const entry of state.entries) {
    addImportedReport({...prepareImportedReport(entry.name, entry.report), restoreId: entry.restore_id});
  }
  restoreHistory = state.restores.filter(detail => typeof detail?.id === 'string'
    && [detail.restored, detail.skipped].every(list => Array.isArray(list) && list.every(name => typeof name === 'string'))
    && (detail.undone_count === null || Number.isInteger(detail.undone_count) && detail.undone_count >= 0));
  renderRestoreHistory();
  if (importedReports.size) importStatus.textContent = '已恢复 ' + importedReports.size + ' 份本地导入报告';
} catch {
  importStatus.textContent = '无法读取本地导入记录，可重新导入并在当前页面使用';
}
renderImports();

function reportFor(choice) {
  const imported = importedReports.get(choice.value);
  if (imported) return imported;
  const row = rows[Number(choice.value)];
  return {
    info: {path: choice.selectedOptions[0].textContent, status: row.dataset.status},
    scenarios: JSON.parse(row.dataset.scenarios),
  };
}

for (const input of document.querySelectorAll('#report-import input[type=file]')) {
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    try {
      const report = JSON.parse(await file.text());
      if (input.files[0] !== file) return;
      const {value, duplicate} = addImportedReport(prepareImportedReport(file.name, report));
      const storageStatus = persistImports([importedReports.get(value)]);
      renderImports();
      renderRestorePreview();
      form.elements[input.dataset.target].value = value;
      resetComparison();
      const role = input.dataset.target === 'before' ? '基线' : '当前报告';
      importStatus.textContent = (duplicate ? '已复用重复报告 ' : '已导入 ') + file.name + ' 并选为' + role
        + storageStatus;
    } catch (error) {
      if (input.files[0] === file) importStatus.textContent = '无法导入 ' + file.name + '：' + error.message;
    } finally {
      if (input.files[0] === file) input.value = '';
    }
  });
}
form.addEventListener('change', resetComparison);
form.addEventListener('submit', event => {
  event.preventDefault();
  resetComparison();
  const {before, after} = form.elements;
  if (!before.value || !after.value || before.value === after.value) {
    comparisonStatus.textContent = '请选择两份不同的报告';
    return;
  }
  const baseline = reportFor(before);
  const current = reportFor(after);
  const results = [];
  let regressions = 0, failures = 0, recovered = 0;
  for (const [index, previous] of baseline.scenarios.entries()) {
    const change = compareScenario(previous, current.scenarios[index]);
    results.push(change);
    if (change.regression) regressions++;
    if (change.new_failure) failures++;
    if (change.recovered) recovered++;
    const tags = [
      change.regression && '回归', change.new_failure && '新失败', change.recovered && '已恢复',
    ].filter(Boolean);
    const delta = change.duration_delta_ms;
    const reason = [
      change.baseline.error && '基线：' + displayError(change.baseline.error),
      change.current.error && '当前：' + displayError(change.current.error),
    ].filter(Boolean).join('\\n');
    const tr = differenceRows.insertRow();
    if (change.regression) tr.className = 'regression';
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = previous.title;
    tr.append(name);
    for (const [label, value] of [
      ['状态变化', change.baseline.status + ' → ' + change.current.status],
      ['耗时', ms(change.baseline.duration_ms) + ' → ' + ms(change.current.duration_ms)],
      ['耗时差', delta === null ? '不可比' : (delta > 0 ? '+' : '') + ms(delta)],
      ['变化', tags.join('／') || '—'],
      ['失败原因', reason || '—'],
    ]) {
      const td = tr.insertCell();
      td.dataset.label = label;
      td.textContent = value;
    }
  }
  comparisonStatus.textContent = '8 个场景 · ' + regressions + ' 项回归 · ' + failures + ' 项新失败 · ' + recovered + ' 项恢复';
  selectedComparison = {
    schema_version: 1,
    kind: 'browser-report-comparison',
    baseline: baseline.info,
    current: current.info,
    summary: {scenes: results.length, regressions, new_failures: failures, recovered},
    exit_code: regressions || failures ? 1 : 0,
    results,
  };
  output.hidden = false;
  exportButtons.hidden = false;
});
`.replaceAll('\r\n', '\n');
const pageHash = createHash('sha256').update(pageScript).digest('base64');

function render(rows) {
  const paths = [...new Set(rows.flatMap(row => row.comparison ? [row.comparison.baseline.path] : []))];
  const baselineIds = new Map(paths.map((path, index) => [path, String(index)]));
  const baselineOptions = paths.map(path => {
    const name = basename(path);
    const distinct = paths.some(other => other !== path && basename(other) === name);
    const label = distinct ? path : name;
    return `<option value="${baselineIds.get(path)}">${escapeHtml(label)}</option>`;
  }).join('');
  const reportOptions = rows.map(({name, scenarios}, index) => scenarios
    ? `<option value="${index}">${escapeHtml(name)}</option>` : '').join('');
  const body = rows.map(({name, html, report, comparison, comparisonFile, scenarios}) => `
    <tr data-scenarios="${escapeHtml(JSON.stringify(scenarios))}" data-status="${report.status}" data-regression="${comparison ? (comparison.summary.regressions ? 'yes' : 'no') : 'uncompared'}" data-baseline="${comparison ? baselineIds.get(comparison.baseline.path) : 'uncompared'}">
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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${pageHash}'; form-action 'none'">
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
#history-filters, #report-compare, #report-import { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; margin: 18px 0 10px; }
#history-filters label, #report-compare label, #report-import label { display: grid; gap: 4px; min-width: 0; max-width: 100%; font-size: .9rem; }
#history-filters select, #history-filters button, #report-compare select, #report-compare button, #comparison-export button, #import-management button { font: inherit; color: inherit; background: #fcfefa; border: 1px solid #869f90; border-radius: 6px; padding: 7px; max-width: 100%; }
#report-import input { font: inherit; max-width: 100%; }
#import-management { margin: 12px 0; }
#imported-reports { padding: 0; list-style: none; }
#imported-reports li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 0; }
#imported-reports span { overflow-wrap: anywhere; min-width: 0; }
#imported-reports button { flex-shrink: 0; }
#import-management button:disabled { opacity: .55; }
#restore-preview, #restore-history, #restore-history-file-panel, #restore-view-preview, #restore-view-result { min-width: 0; margin: 12px 0; padding: 12px; border: 1px solid #d4e2d7; border-radius: 6px; background: #fcfefa; }
#restore-preview legend, #restore-history legend, #restore-history-file-panel legend, #restore-view-preview legend, #restore-view-result legend { font-weight: 700; }
#restore-preview-items, #restore-view-preview-items { padding: 0; list-style: none; }
#restore-view-preview-items li { margin: 8px 0; overflow-wrap: anywhere; }
#restore-filters { margin-top: 10px; }
#restore-filters select, #restore-filters input {
  color: inherit; background: #fcfefa; border: 1px solid #869f90; border-radius: 6px; padding: 7px; box-sizing: border-box;
}
#restore-result li, #restore-view-result li { overflow-wrap: anywhere; }
#restore-history label, #restore-history-file-panel label { display: grid; gap: 4px; min-width: 0; max-width: 100%; }
#restore-history select, #restore-history input, #restore-history-file-panel input, #restore-history-file-panel select { min-width: 0; max-width: 100%; font: inherit; }
#batch-filters, #restore-history-viewer-filters, #restore-view-batch-filters { margin: 8px 0; }
#restore-history-view-choice { width: min(100%, 28rem); }
#restore-history-file-status { overflow-wrap: anywhere; }
.restore-export-batch { background: #fcfefa; border: 1px solid #d4e2d7; border-radius: 6px; padding: 12px; margin-top: 12px; overflow-wrap: anywhere; }
.restore-export-batch h2 { margin-top: 0; }
#restore-preview-items label, #restore-view-preview-items label { display: flex; gap: 6px; align-items: start; padding: 4px 0; overflow-wrap: anywhere; }
.import-actions { display: flex; flex-wrap: wrap; align-items: end; gap: 8px; }
.import-actions label { display: grid; gap: 4px; max-width: 100%; min-width: 0; font-size: .9rem; }
.import-actions input { max-width: 100%; font: inherit; }
tr[hidden], #comparison-results[hidden], #comparison-export[hidden] { display: none; }
#comparison-export { display: flex; flex-wrap: wrap; gap: 8px; margin: 10px 0; }
#comparison-results { margin-bottom: 24px; }
#comparison-results td:last-child { white-space: pre-wrap; overflow-wrap: anywhere; }
.regression { background: #fff1ea; }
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
<section aria-label="双报告对比">
<h2>双报告对比</h2>
<div id="report-import" role="group" aria-label="导入本地验收报告">
<label>导入基线 JSON<input type="file" accept=".json,application/json" data-target="before"></label>
<label>导入当前 JSON<input type="file" accept=".json,application/json" data-target="after"></label>
</div>
<p id="import-status" role="status"></p>
<div id="import-management" role="group" aria-label="已导入报告">
<h3>已导入报告</h3>
<p id="imports-empty">暂无本地导入报告</p>
<ul id="imported-reports"></ul>
<div class="import-actions">
<button type="button" id="clear-imports" disabled>清空导入记录</button>
<button type="button" id="backup-imports" disabled>备份导入记录</button>
<label>恢复导入备份<input type="file" id="restore-backup" accept=".json,application/json"></label>
</div>
<fieldset id="restore-preview" hidden>
<legend>备份预览</legend>
<p id="restore-preview-summary" role="status"></p>
<div id="restore-filters" class="import-actions" role="group" aria-label="备份预览筛选">
<label>搜索报告名<input id="restore-search" type="search"></label>
<label>备份通过状态<select id="restore-status">
<option value="">全部状态</option><option value="PASS">全通过</option><option value="FAIL">未通过</option>
</select></label>
<label>重复状态<select id="restore-duplicates">
<option value="">全部条目</option><option value="no">可恢复</option><option value="yes">重复</option>
</select></label>
</div>
<p id="restore-selection" role="status"></p>
<div class="import-actions">
<button type="button" id="select-visible-restores" disabled>全选可见项</button>
<button type="button" id="clear-visible-restores" disabled>取消勾选可见项</button>
</div>
<ul id="restore-preview-items"></ul>
<button type="button" id="confirm-restore" disabled>恢复所选</button>
<button type="button" id="cancel-restore">取消预览</button>
</fieldset>
<fieldset id="restore-history" hidden>
<legend>备份恢复历史</legend>
<div id="batch-filters" class="import-actions" role="group" aria-label="恢复批次筛选">
<label>搜索批次报告名<input id="batch-search" type="search"></label>
<label>开始日期（UTC）<input id="batch-date-from" type="date"></label>
<label>结束日期（UTC）<input id="batch-date-to" type="date"></label>
<label>撤销状态<select id="batch-undo-filter">
<option value="">全部状态</option><option value="pending">未撤销</option><option value="undone">已撤销</option>
</select></label>
<button type="button" id="clear-batch-filters">清空批次筛选</button>
</div>
<p id="batch-filter-status" role="status"></p>
<div class="import-actions">
<button type="button" id="export-batches-html">导出批次 HTML</button>
<button type="button" id="export-batches-json">导出批次 JSON</button>
</div>
<label>恢复批次 <select id="restore-batches"></select></label>
<div id="restore-result" hidden>
<h4>已恢复</h4><ul id="restore-added"></ul>
<h4>已跳过</h4><ul id="restore-skipped"></ul>
<button type="button" id="undo-restore" disabled>撤销所选批次</button>
<p id="restore-undo-status" role="status"></p>
</div></fieldset>
<fieldset id="restore-history-file-panel">
<legend>查看导出的恢复历史</legend>
<div class="import-actions">
<label>导入恢复历史 JSON<input type="file" id="restore-history-file" accept=".json,application/json" multiple></label>
<button type="button" id="backup-restore-history-views" disabled>备份查看记录</button>
<label>恢复查看记录备份<input type="file" id="restore-history-view-backup" accept=".json,application/json"></label>
</div>
<p id="restore-history-file-status" role="status"></p>
<fieldset id="restore-view-preview" hidden>
<legend>查看记录备份预览</legend>
<p id="restore-view-preview-summary" role="status"></p>
<div class="import-actions" role="group" aria-label="查看记录备份筛选">
<label>搜索记录名<input type="search" id="restore-view-preview-search"></label>
<label>重复状态<select id="restore-view-preview-duplicates">
<option value="">全部记录</option><option value="no">可恢复</option><option value="yes">重复</option>
</select></label>
</div>
<p id="restore-view-preview-selection" role="status"></p>
<div class="import-actions">
<button type="button" id="select-visible-restore-views" disabled>全选可见可恢复项</button>
<button type="button" id="clear-visible-restore-views" disabled>取消勾选可见项</button>
</div>
<ul id="restore-view-preview-items"></ul>
<button type="button" id="confirm-restore-views" disabled>恢复勾选记录</button>
<button type="button" id="cancel-restore-views">取消预览</button>
</fieldset>
<fieldset id="restore-view-result" hidden>
<legend>查看记录恢复历史</legend>
<form id="restore-view-batch-filters" class="import-actions" aria-label="查看记录恢复批次筛选">
<label>搜索记录名<input name="report_name" type="search"></label>
<label>开始日期（UTC）<input name="date_from_utc" type="date"></label>
<label>结束日期（UTC）<input name="date_to_utc" type="date"></label>
<label>撤销状态<select name="undo_status">
<option value="">全部状态</option><option value="pending">未撤销</option><option value="undone">已撤销</option>
</select></label>
<button type="button" id="clear-restore-view-batch-filters">清空批次筛选</button>
</form>
<p id="restore-view-batch-filter-status" role="status"></p>
<div class="import-actions">
<button type="button" id="export-restore-view-batches-html">导出查看批次 HTML</button>
<button type="button" id="export-restore-view-batches-json">导出查看批次 JSON</button>
</div>
<label>恢复批次<select id="restore-view-batch-choice"></select></label>
<div id="restore-view-batch-details" hidden>
<h4>已恢复</h4>
<ul id="restore-view-result-added"></ul>
<h4>已跳过</h4>
<ul id="restore-view-result-skipped"></ul>
<button type="button" id="undo-restore-views" disabled>撤销所选查看记录恢复批次</button>
<p id="restore-view-undo-status" role="status"></p>
</div></fieldset>
<div id="restore-history-viewer" hidden>
<div class="import-actions">
<label>查看记录<select id="restore-history-view-choice"></select></label>
<button type="button" id="close-restore-history-view">移除所选查看记录</button>
</div>
<form id="restore-history-viewer-filters" class="import-actions" aria-label="导入的恢复历史筛选">
<label>搜索报告或记录名<input name="report_name" type="search"></label>
<label>开始日期（UTC）<input name="date_from_utc" type="date"></label>
<label>结束日期（UTC）<input name="date_to_utc" type="date"></label>
<label>撤销状态<select name="undo_status">
<option value="">全部状态</option><option value="pending">未撤销</option><option value="undone">已撤销</option>
</select></label>
</form>
<p id="restore-history-viewer-count" role="status"></p>
<div id="restore-history-viewer-results"></div>
</div></fieldset>
</div>
<form id="report-compare">
<label>对比基线<select name="before"><option value="">选择基线报告</option>${reportOptions}</select></label>
<label>对比当前<select name="after"><option value="">选择当前报告</option>${reportOptions}</select></label>
<button type="submit">比较报告</button>
</form>
<p id="comparison-status" role="status"></p>
<div id="comparison-export" hidden>
<button type="button" id="export-html">导出 HTML</button>
<button type="button" id="export-json">导出 JSON</button>
</div>
<table id="comparison-results" hidden><thead><tr>
<th scope="col">场景</th><th scope="col">状态变化</th><th scope="col">耗时</th><th scope="col">耗时差</th><th scope="col">变化</th><th scope="col">失败原因</th>
</tr></thead><tbody></tbody></table>
</section>
<div id="history-filters" role="group" aria-label="筛选验收记录">
<label>通过状态<select name="status">
  <option value="">全部状态</option><option value="PASS">全通过</option><option value="FAIL">未通过</option>
</select></label>
<label>回归情况<select name="regression">
  <option value="">全部情况</option><option value="yes">有回归</option><option value="no">无回归</option><option value="uncompared">未对比</option>
</select></label>
<label>基线<select name="baseline">
  <option value="">全部基线</option><option value="uncompared">无基线</option>${baselineOptions}
</select></label>
<button type="button" id="reset-filters">清空筛选</button>
</div>
<p id="visible-count" role="status">显示 ${rows.length} / ${rows.length} 次验收</p>
<table><thead><tr><th scope="col">开始时间 UTC</th><th scope="col">通过</th><th scope="col">回归</th><th scope="col">基线</th><th scope="col">报告</th></tr></thead>
<tbody id="history-records">${body}</tbody></table>
</main><script>${pageScript}</script></body></html>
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
