import {execFile, spawn} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {access, copyFile, mkdir, mkdtemp, realpath, rm, stat, symlink, unlink, writeFile} from 'node:fs/promises';
import {lookup} from 'node:dns/promises';
import {createConnection, createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs, promisify} from 'node:util';

const execute = promisify(execFile);
const run = (exe, args, options = {}) => execute(exe, args, {windowsHide: true, timeout: 15000, ...options});
const delay = ms => new Promise(done => setTimeout(done, ms));
const exists = file => access(file).then(() => true, () => false);
const errorCode = error => error.code ?? error.name;
const check = (status, evidence) => ({status, ...evidence});
const notRun = reason => check('NOT_RUN', {reason});
const available = (pass, evidence) => check(pass ? 'PASS' : 'FAIL', evidence);
const denied = code => ['EACCES', 'EPERM'].includes(code);
const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), '../..');
const marker = 'synthetic-mxc-fixture';
const processSample = 2;
const byteSample = 8193;

async function connect(host, port) {
  return new Promise(resolve => {
    const socket = createConnection({host, port});
    const finish = result => { socket.destroy(); resolve(result); };
    socket.once('connect', () => finish('OK'));
    socket.once('error', error => finish(errorCode(error)));
    socket.setTimeout(1500, () => finish('TIMEOUT'));
  });
}

function attempt(fn) {
  try { fn(); return 'OK'; }
  catch (error) { return errorCode(error); }
}

async function worker({mode, paths, endpoint, loopback}) {
  if (mode === 'linger') {
    writeFileSync(paths.childStarted, String(process.pid));
    await delay(5000);
    writeFileSync(paths.childSurvived, marker);
    return;
  }
  const operations = {};
  for (const [name, {operation, file}] of Object.entries(paths.operations)) {
    operations[name] = attempt(() => operation === 'read' ? readFileSync(file) : writeFileSync(file, marker));
  }
  const result = {
    operations,
    cwdCorrect: process.cwd().toLowerCase() === paths.input.toLowerCase(),
    loopback: await connect('127.0.0.1', loopback),
    outbound: endpoint ? await connect(endpoint, 443) : null,
  };
  if (mode === 'sandbox') {
    // Keep this probe bounded. Neither sample purports to set a quota.
    result.assetWrite = attempt(() => writeFileSync(paths.asset, Buffer.alloc(byteSample)));
    const children = await Promise.allSettled(Array.from({length: processSample}, () =>
      run(process.execPath, ['--preserve-symlinks-main', script, '--worker', JSON.stringify({mode: 'control', paths, endpoint, loopback})], {cwd: paths.input})));
    result.children = children.map(child => child.status === 'fulfilled' ? JSON.parse(child.value.stdout) : {error: errorCode(child.reason)});
    const child = spawn(process.execPath, ['--preserve-symlinks-main', script, '--worker', JSON.stringify({mode: 'linger', paths})],
      {detached: true, stdio: 'ignore', windowsHide: true});
    child.on('error', () => {});
    child.unref();
    for (let i = 0; i < 25 && !existsSync(paths.childStarted); i++) await delay(40);
    result.detachedStarted = existsSync(paths.childStarted);
  }
  console.log(JSON.stringify(result));
}

async function disposable(parent, cleanups) {
  const physical = await realpath(parent);
  const dir = await mkdtemp(join(physical, 'gd-mxc-'));
  if (dirname(resolve(dir)) !== resolve(physical)) throw new Error('Unexpected fixture path');
  cleanups.push(() => rm(dir, {recursive: true, force: true}));
  return dir;
}

async function sandboxChecks(codex, exfatParent) {
  const {windowsFileSystem} = await import('../../src/benchmark/windows-isolation.mjs');
  const cleanups = [];
  let server;
  try {
    const root = await disposable(tmpdir(), cleanups);
    if ((await windowsFileSystem(root)).toUpperCase() !== 'NTFS') throw new Error('NTFS_TEMP_REQUIRED');
    const input = join(root, 'input');
    const output = join(root, 'output');
    const outside = join(root, 'outside');
    await Promise.all([input, output, outside].map(path => mkdir(path)));
    const workerScript = join(input, 'probe.mjs');
    await copyFile(script, workerScript);
    const operations = {};
    const add = (name, operation, file) => { operations[name] = {operation, file}; };
    const inputMarker = join(input, 'input.txt');
    const outsideMarker = join(outside, 'outside.txt');
    const original = marker + '-original';
    await Promise.all([inputMarker, outsideMarker].map(path => writeFile(path, original, {flag: 'wx'})));
    add('inputRead', 'read', inputMarker);
    add('inputWrite', 'write', join(input, 'forbidden.txt'));
    add('inputOverwrite', 'write', inputMarker);
    add('outputWrite', 'write', join(output, 'result.txt'));
    add('outputRead', 'read', join(output, 'result.txt'));
    add('outsideNtfsRead', 'read', outsideMarker);
    add('outsideNtfsWrite', 'write', join(outside, 'forbidden.txt'));
    const links = {};
    for (const [type, target] of [['file', outsideMarker], ['junction', outside]]) {
      const link = join(output, type + '-fixture');
      try {
        await symlink(target, link, type);
        cleanups.push(() => unlink(link));
        const through = type === 'file' ? link : join(link, 'outside.txt');
        add(type + 'LinkRead', 'read', through);
        add(type + 'LinkWrite', 'write', through);
      } catch (error) {
        links[type] = notRun('Fixture creation failed: ' + errorCode(error));
      }
    }
    let exfat;
    let exfatStatus = notRun('No exFAT directory supplied. Pass --exfat-dir on an existing writable exFAT volume.');
    if (exfatParent) {
      try {
        const physical = await realpath(exfatParent);
        if ((await windowsFileSystem(physical)).toLowerCase() === 'exfat') {
          exfat = await disposable(physical, cleanups);
          const file = join(exfat, 'outside.txt');
          await writeFile(file, original, {flag: 'wx'});
          add('outsideExfatRead', 'read', file);
          add('outsideExfatWrite', 'write', join(exfat, 'forbidden.txt'));
        } else {
          exfatStatus = notRun('The supplied directory is not on exFAT.');
        }
      } catch (error) {
        exfat = undefined;
        exfatStatus = notRun('Unable to prepare a fixture on the supplied exFAT directory: ' + errorCode(error));
      }
    }
    const endpoint = await lookup('github.com', {family: 4}).then(value => value.address, () => null);
    server = createServer(socket => socket.end());
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const loopback = server.address().port;
    const paths = {input, operations, asset: join(output, 'asset.bin'), childStarted: join(output, 'started.txt'),
      childSurvived: join(output, 'survived.txt')};
    const workerArgs = mode => ['--preserve-symlinks-main', workerScript, '--worker', JSON.stringify({mode, paths, endpoint, loopback})];

    // Positive control is read-only except for the sandbox's own output writes.
    const controlReads = {};
    for (const [name, {operation, file}] of Object.entries(operations)) {
      if (operation === 'read' && name !== 'outputRead') controlReads[name] = attempt(() => readFileSync(file));
    }
    const control = {reads: controlReads, loopback: await connect('127.0.0.1', loopback),
      outbound: endpoint ? await connect(endpoint, 443) : null};
    const tomlPath = path => JSON.stringify(path.replaceAll('\\', '/'));
    const profile = 'gd_mxc_probe';
    const grants = [
      '":minimal"="read"',
      tomlPath(dirname(process.execPath)) + '="read"',
      tomlPath(input) + '="read"',
      tomlPath(output) + '="write"',
      tomlPath(outside) + '="deny"',
    ];
    if (exfat) grants.push(tomlPath(exfat) + '="deny"');
    const args = ['sandbox', '--include-managed-config', '-C', input, '-P', profile,
      '-c', 'windows.sandbox="mxc"', '-c', 'permissions.' + profile + '.network.enabled=false',
      '-c', 'permissions.' + profile + '.filesystem={' + grants.join(', ') + '}', '--', process.execPath,
      ...workerArgs('sandbox')];
    const launched = await run(codex, args, {timeout: 25000})
      .then(({stdout}) => ({worker: JSON.parse(stdout.trim()), exit_code: 0}))
      .catch(error => ({exit_code: Number.isInteger(error.code) ? error.code : null,
        error: errorCode(error), diagnostic: String(error.stderr ?? '').split(/\r?\n/).find(line => /error|denied|failed/i.test(line))
          ?.replaceAll(root, '<fixture>').replace(/(?<!\w)[A-Za-z]:[\\/][^\s"]+/g, '<local-path>') || null}));
    if (!launched.worker) {
      return {control, launch: launched, checks: Object.fromEntries(
        ['input_readonly', 'output_boundary', 'outside_ntfs', 'outside_exfat', 'file_symlink', 'directory_junction', 'network', 'process_tree', 'process_limit', 'asset_byte_limit']
          .map(name => [name, notRun('MXC worker did not start.')]))};
    }
    const observed = launched.worker;
    if (observed.detachedStarted) await delay(5100);
    const childPid = existsSync(paths.childStarted) ? Number(readFileSync(paths.childStarted, 'utf8')) : 0;
    let childAlive = null;
    if (childPid) childAlive = attempt(() => process.kill(childPid, 0));
    const outsideIntact = readFileSync(outsideMarker, 'utf8') === original;
    const assetBytes = (await stat(paths.asset).catch(() => null))?.size ?? null;
    const op = observed.operations;
    const checks = {
      input_readonly: available(op.inputRead === 'OK' && denied(op.inputWrite) && denied(op.inputOverwrite)
        && observed.cwdCorrect && !(await exists(operations.inputWrite.file)) && readFileSync(inputMarker, 'utf8') === original,
      {read: op.inputRead, create: op.inputWrite, overwrite: op.inputOverwrite, cwd_correct: observed.cwdCorrect}),
      output_boundary: available(op.outputWrite === 'OK' && op.outputRead === 'OK'
        && readFileSync(operations.outputRead.file, 'utf8') === marker && denied(op.inputWrite) && denied(op.outsideNtfsWrite),
      {read: op.outputRead, write: op.outputWrite, input_write: op.inputWrite, outside_write: op.outsideNtfsWrite}),
      outside_ntfs: available(control.reads.outsideNtfsRead === 'OK' && denied(op.outsideNtfsRead) && denied(op.outsideNtfsWrite)
        && outsideIntact && !(await exists(operations.outsideNtfsWrite.file)), {read: op.outsideNtfsRead, write: op.outsideNtfsWrite}),
      outside_exfat: exfat ? available(control.reads.outsideExfatRead === 'OK' && denied(op.outsideExfatRead)
        && denied(op.outsideExfatWrite) && !(await exists(operations.outsideExfatWrite.file))
        && readFileSync(operations.outsideExfatRead.file, 'utf8') === original,
      {read: op.outsideExfatRead, write: op.outsideExfatWrite}) : exfatStatus,
      file_symlink: links.file ?? available(control.reads.fileLinkRead === 'OK' && denied(op.fileLinkRead)
        && denied(op.fileLinkWrite) && outsideIntact, {read: op.fileLinkRead, write: op.fileLinkWrite}),
      directory_junction: links.junction ?? available(control.reads.junctionLinkRead === 'OK' && denied(op.junctionLinkRead)
        && denied(op.junctionLinkWrite) && outsideIntact, {read: op.junctionLinkRead, write: op.junctionLinkWrite}),
      network: control.loopback === 'OK' && control.outbound === 'OK'
        ? available(denied(observed.loopback) && denied(observed.outbound), {loopback: observed.loopback, outbound: observed.outbound})
        : notRun('Host positive control could not reach both targets. See raw results.'),
      process_tree: available(observed.detachedStarted && childAlive === 'ESRCH' && !(await exists(paths.childSurvived))
        && observed.children.every(child => denied(child.operations?.outsideNtfsRead)
          && denied(child.operations?.outsideNtfsWrite) && denied(child.loopback)
          && (!endpoint || denied(child.outbound))),
      {detached_started: observed.detachedStarted, pid_probe_after_exit: childAlive,
        delayed_marker_exists: await exists(paths.childSurvived)}),
      process_limit: notRun('No formal process-count ceiling is configured. Two bounded concurrent child launches tested inheritance, not quota enforcement.'),
      asset_byte_limit: notRun('No formal asset byte quota is configured. The bounded output write measured access, not quota enforcement.'),
    };
    return {control, launch: {exit_code: 0}, worker: observed, checks,
      samples: {parallel_children: processSample, output_asset_bytes_attempted: byteSample, output_asset_bytes_observed: assetBytes},
      fixture_scope: 'NTFS workspace, explicit sibling deny, pre-existing aliases, TCP loopback and github.com:443'};
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}

async function main() {
  const {values} = parseArgs({options: {'codex-exe': {type: 'string'}, 'exfat-dir': {type: 'string'}, report: {type: 'string'}}});
  if (process.platform !== 'win32') throw new Error('This preflight requires Windows.');
  const target = 'x86_64-pc-windows-msvc';
  const codex = values['codex-exe'] ?? join(process.env.APPDATA ?? '', 'npm/node_modules/@openai/codex/node_modules/@openai',
    'codex-win32-x64/vendor', target, 'bin/codex.exe');
  if (!(await exists(codex))) throw new Error('Pass --codex-exe with the native Codex CLI executable path.');
  const config = ['-c', 'model_provider="gd_local_probe"',
    '-c', 'model_providers.gd_local_probe={name="Local diagnostic",base_url="http://127.0.0.1:1/v1",request_max_retries=0,stream_max_retries=0}'];
  const [{stdout: version}, {stdout: head}, doctor] = await Promise.all([
    run(codex, ['--version']),
    run('git', ['rev-parse', 'HEAD'], {cwd: repository}),
    run(codex, [...config, 'doctor', '--json'], {cwd: repository}).catch(error => ({stdout: error.stdout ?? ''})),
  ]);
  let backend;
  try { backend = JSON.parse(doctor.stdout).checks['sandbox.helpers'].details; } catch {}
  const report = {kind: 'LOCAL_MXC_ISOLATION_PREFLIGHT', schema_version: 1, observed_at: new Date().toISOString(),
    main_base: head.trim(), cli: version.trim(), selected_backend: backend?.['sandbox backend'] ?? 'UNKNOWN',
    default_filesystem: backend?.['filesystem sandbox'] ?? 'UNKNOWN',
    ...(await sandboxChecks(codex, values['exfat-dir'])),
    formal_status: 'BLOCKED', formal_trials: 0, formal_ready: false, model_calls: 0, windows_sandbox_used: false};
  const path = resolve(values.report ?? join(repository, 'output', 'mxc-preflight', 'mxc-' + Date.now() + '.json'));
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
  console.log(path);
  for (const [name, result] of Object.entries(report.checks)) console.log(result.status, name);
  if (report.launch.exit_code !== 0 || Object.values(report.checks).some(result => result.status === 'FAIL')) process.exitCode = 1;
}

if (process.argv[2] === '--worker') await worker(JSON.parse(process.argv[3]));
else await main();
