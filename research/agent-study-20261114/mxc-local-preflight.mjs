import {execFile, spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {access, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile} from 'node:fs/promises';
import {createSocket} from 'node:dgram';
import {lookup, Resolver} from 'node:dns/promises';
import {createConnection, createServer} from 'node:net';
import {release, tmpdir} from 'node:os';
import {dirname, join, parse, resolve} from 'node:path';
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
const treeLimit = 16;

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

async function measuredJobLimit(executable) {
  if (!executable) return notRun('Native Job Object helper compiler unavailable or compilation failed.');
  let stdout;
  try {
    ({stdout} = await run(executable, [], {timeout: 12000}));
  } catch (error) {
    return notRun('Native Job Object helper could not complete: ' + errorCode(error));
  }
  const line = stdout.trim();
  if (line.startsWith('NOT_RUN ')) return notRun(line.slice(8));
  const observed = /^MEASURED ([01]) (-?\d+) ([01])$/.exec(line);
  if (!observed) return check('FAIL', {reason: 'Unexpected Job Object output.'});
  const [, within, rejection, slot] = observed.map(Number);
  // CreateProcess can fail with a Win32 code, or the excess child can exit with NTSTATUS.
  const deniedByQuota = rejection === 1816 || rejection === -1073741756;
  return available(within === 1 && deniedByQuota && slot === 1,
    {authority: 'Windows nested Job Object around the fixed MXC helper', active_process_limit: 2,
      within_limit: within === 1, excess_error: rejection, quota_rejection: deniedByQuota, slot_reusable: slot === 1});
}

async function mediatedAssetProbe(root) {
  const {DEFAULT_BUDGET} = await import('../../src/benchmark/ab.mjs');
  const {createUsageLedger} = await import('../../src/benchmark/executor-preflight.mjs');
  const budget = DEFAULT_BUDGET;
  const binding = {trialId: 'mxc-local-asset-probe', sourceId: 'trusted-local-fixture', nonce: randomUUID()};
  const ledger = createUsageLedger({...binding, budget});
  const counters = bytes => ({tokens: 0, reasoning_tokens: 0, tool_calls: 0, steps: 0, asset_bytes: bytes});
  const first = join(root, 'admitted.bin');
  const excess = join(root, 'rejected.bin');
  ledger.startAttempt(1);
  ledger.reserve({id: 'within', ceiling: counters(budget.asset_bytes)});
  const payload = Buffer.alloc(budget.asset_bytes);
  await writeFile(first, payload, {flag: 'wx'});
  const bytes = (await stat(first)).size;
  ledger.record({source_id: binding.sourceId, trial_id: binding.trialId, nonce: binding.nonce,
    sequence: 1, attempt: 1, operation_id: 'within', cumulative: counters(bytes)});
  ledger.finishAttempt({status: 'COMPLETED', artifactDigest: createHash('sha256').update(payload).digest('hex')});
  ledger.startAttempt(2);
  let rejection = null;
  try {
    // Use the original cumulative budget, including the prior attempt.
    ledger.reserve({id: 'excess', ceiling: counters(1)});
    await writeFile(excess, Buffer.alloc(1), {flag: 'wx'});
  } catch (error) {
    rejection = errorCode(error);
  }
  const excessFileExists = await exists(excess);
  return available(bytes === budget.asset_bytes && rejection === 'BUDGET_RESERVATION_EXCEEDED' && !excessFileExists,
    {authority: 'trusted local ledger and exclusively mediated fixture write', limit_bytes: budget.asset_bytes,
      admitted_bytes: bytes, excess_attempt_bytes: 1, rejection, excess_file_exists: excessFileExists});
}

async function udpEcho(host, port, type) {
  const socket = createSocket(type);
  return new Promise(resolve => {
    let finished = false;
    const finish = result => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      socket.close();
      resolve(result);
    };
    const timeout = setTimeout(() => finish('TIMEOUT'), 1200);
    socket.once('error', error => finish(errorCode(error)));
    socket.once('message', data => finish(data.toString() === marker ? 'OK' : 'WRONG_MARKER'));
    socket.send(marker, port, host, error => { if (error) finish(errorCode(error)); });
  });
}

async function loopbackListeners() {
  const listeners = [];
  const addresses = {};
  for (const [ip, host, type] of [['ipv4', '127.0.0.1', 'udp4'], ['ipv6', '::1', 'udp6']]) {
    const tcp = createServer(socket => socket.end());
    const udp = createSocket(type);
    udp.on('message', (data, peer) => udp.send(data, peer.port, peer.address, () => {}));
    for (const [protocol, server] of [['tcp', tcp], ['udp', udp]]) {
      const port = await new Promise(resolve => {
        server.once('error', error => resolve(errorCode(error)));
        const ready = () => resolve(server.address().port);
        if (protocol === 'tcp') server.listen(0, host, ready);
        else server.bind(0, host, ready);
      });
      if (typeof port === 'number') listeners.push(server);
      addresses[protocol + '_' + ip] = {host, port, type};
    }
  }
  return {addresses, close: () => Promise.all(listeners.map(server => new Promise(resolve => server.close(resolve))))};
}

async function reachLoopback(addresses) {
  const entries = await Promise.all(Object.entries(addresses).map(async ([name, {host, port, type}]) => {
    if (typeof port !== 'number') return [name, 'BIND_' + port];
    return [name, name.startsWith('tcp') ? await connect(host, port) : await udpEcho(host, port, type)];
  }));
  return Object.fromEntries(entries);
}

async function dnsProbe() {
  const resolver = new Resolver({timeout: 1200, tries: 1});
  return resolver.resolve4('github.com').then(() => 'OK', errorCode);
}

async function reachOutbound(targets) {
  const [ipv4, ipv6, dns] = await Promise.all([
    targets.ipv4 ? connect(targets.ipv4, 443) : null,
    targets.ipv6 ? connect(targets.ipv6, 443) : null,
    dnsProbe(),
  ]);
  return {tcp_public_ipv4: ipv4, tcp_public_ipv6: ipv6, dns_query: dns};
}

async function networkWorker({paths, host, targets}) {
  const listeners = await loopbackListeners();
  try {
    writeFileSync(paths.networkPorts, JSON.stringify(listeners.addresses));
    const [egress, outbound] = await Promise.all([reachLoopback(host), reachOutbound(targets)]);
    for (let i = 0; i < 160 && !existsSync(paths.networkDone); i++) await delay(50);
    console.log(JSON.stringify({egress, outbound, host_finished: existsSync(paths.networkDone)}));
  } finally {
    await listeners.close();
  }
}

async function networkBoundaries(codex, args, workerArgs, paths, ipv4) {
  const listeners = await loopbackListeners();
  try {
    const ipv6 = await lookup('www.cloudflare.com', {family: 6}).then(result => result.address, () => null);
    const targets = {ipv4, ipv6};
    const [loopback, outbound] = await Promise.all([reachLoopback(listeners.addresses), reachOutbound(targets)]);
    const running = run(codex, [...args, ...workerArgs('network', {host: listeners.addresses, targets})], {timeout: 15000})
      .then(({stdout}) => JSON.parse(stdout.trim()), error => ({error: errorCode(error)}));
    let addresses;
    for (let i = 0; i < 100 && !addresses; i++) {
      try { addresses = JSON.parse(readFileSync(paths.networkPorts, 'utf8')); }
      catch { await delay(40); }
    }
    let ingress;
    try {
      if (addresses) ingress = await reachLoopback(addresses);
    } finally {
      await writeFile(paths.networkDone, marker);
    }
    const actual = await running;
    if (!addresses || actual.error || !actual.host_finished) return notRun('MXC network worker did not complete the probe.');
    const checks = {};
    function measure(control, observed, prefix) {
      for (const [name, result] of Object.entries(control)) {
        checks[prefix + name] = result === 'OK'
          ? available(observed[name] !== 'OK' && observed[name] != null, {host_control: result, sandbox_observed: observed[name]})
          : notRun('Host positive control did not connect: ' + (result ?? 'NO_ADDRESS'));
      }
    }
    measure(loopback, actual.egress, 'sandbox_to_host_');
    measure(loopback, ingress, 'host_to_sandbox_');
    measure(outbound, actual.outbound, '');
    const results = Object.values(checks);
    return check(results.some(item => item.status === 'FAIL') ? 'FAIL'
      : results.some(item => item.status === 'NOT_RUN') ? 'PARTIAL' : 'PASS', {
      checks,
      scope: 'TCP and UDP loopback in both directions, public TCP IPv4/IPv6 and DNS. No assertion of a dedicated network namespace.',
    });
  } finally {
    await listeners.close();
  }
}

async function wholeTreeProbe(jobProbe, codex, args, limit) {
  if (!jobProbe) return notRun('Native Job Object helper compiler unavailable or compilation failed.');
  const launched = await run(jobProbe, ['--launch', String(limit), codex, ...args], {timeout: 25000})
    .catch(error => ({error: errorCode(error)}));
  if (launched.error) return notRun('Outer Job supervisor could not complete: ' + launched.error);
  const lines = launched.stdout.trim().split(/\r?\n/);
  const unsupported = lines.find(line => line.startsWith('NOT_RUN '));
  if (unsupported) return notRun(unsupported.slice(8));
  const accounting = /^TREE (\d+) (\d+) (\d+) (\d+) (-?\d+)$/.exec(lines.at(-1));
  if (!accounting || Number(accounting[5]) !== 0) {
    const tail = [...launched.stderr.trim().split(/\r?\n/), ...lines.slice(0, -1)].find(line => line.trim());
    const diagnostic = tail?.replace(/(?<!\w)[A-Za-z]:[\\/][^\s"]+/g, '<local-path>') ?? null;
    return check('NOT_RUN', {reason: 'MXC launcher did not complete inside the outer Job: ' + (accounting?.[5] ?? 'no accounting'), diagnostic, peak: accounting ? Number(accounting[1]) : null});
  }
  const load = /^LOAD (\d+) (-?\d+) ([01]) ([0-9,]*)$/.exec(lines.at(-2));
  if (!load) return check('FAIL', {reason: 'Missing sandbox worker measurement.'});

  const [, peakReportedActive, peakLive, survivors, unqueryable] = accounting.map(Number);
  const children_started = Number(load[1]);
  const rejection = Number(load[2]);
  const slot_reused = load[3] === '1';
  const held_pids = load[4] ? load[4].split(',').map(Number) : [];
  const quotaRejection = [1816, -1073741756, 3221225540].includes(rejection);
  const childrenCleared = held_pids.length > 0 && held_pids.every(pid => attempt(() => process.kill(pid, 0)) === 'ESRCH');
  const evidence = {
    active_process_limit: limit, peak_job_active_accounting: peakReportedActive, peak_distinct_live_members: peakLive,
    max_unqueryable_members: unqueryable, survivors_after_launcher_exit: survivors - 1, children_started,
    attempted_process_rejection: rejection, quota_rejection: quotaRejection, slot_reused, held_children_cleared: childrenCleared,
    scope: 'Outer job covers supervisor, fixed Codex launcher, MXC shim, worker and probe descendants',
  };
  if (unqueryable) return check('NOT_RUN', {...evidence, reason: 'At least one Job member could not be queried.'});
  return available(peakLive === limit && survivors === 1 && quotaRejection && slot_reused && childrenCleared, evidence);
}

async function worker({mode, paths, endpoint, loopback, host, targets}) {
  if (mode === 'network') return networkWorker({paths, host, targets});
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
    result.jobLimit = await measuredJobLimit(paths.jobProbe);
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
    const compiler = join(process.env.SystemRoot ?? 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const jobProbe = join(input, 'job-probe.exe');
    const compiled = await run(compiler, ['/nologo', '/target:exe', '/out:' + jobProbe,
      fileURLToPath(new URL('./mxc-job-probe.cs', import.meta.url))]).then(() => true, () => false);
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
    const paths = {input, operations, jobProbe: compiled ? jobProbe : null, asset: join(output, 'asset.bin'), childStarted: join(output, 'started.txt'),
      childSurvived: join(output, 'survived.txt'), networkPorts: join(output, 'ports.json'), networkDone: join(output, 'network-done')};
    const workerArgs = (mode, extra) => ['--preserve-symlinks-main', workerScript, '--worker', JSON.stringify({mode, paths, endpoint, loopback, ...extra})];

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
      '-c', 'permissions.' + profile + '.filesystem={' + grants.join(', ') + '}', '--', process.execPath];
    const launched = await run(codex, [...args, ...workerArgs('sandbox')], {timeout: 25000})
      .then(({stdout}) => ({worker: JSON.parse(stdout.trim()), exit_code: 0}))
      .catch(error => ({exit_code: Number.isInteger(error.code) ? error.code : null,
        error: errorCode(error), diagnostic: String(error.stderr ?? '').split(/\r?\n/).find(line => /error|denied|failed/i.test(line))
          ?.replaceAll(root, '<fixture>').replace(/(?<!\w)[A-Za-z]:[\\/][^\s"]+/g, '<local-path>') || null}));
    const assetMediation = await mediatedAssetProbe(root);
    if (!launched.worker) {
      return {control, launch: launched, asset_mediation: assetMediation, checks: Object.fromEntries(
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
      network_boundary_matrix: await networkBoundaries(codex, args, workerArgs, paths, endpoint),
      formal_network_namespace: notRun('Local TCP/UDP/DNS checks do not establish a dedicated network namespace or broker-only channel.'),
      process_limit: observed.jobLimit,
      launcher_process_tree_limit: await wholeTreeProbe(paths.jobProbe, codex, [...args.slice(0, -1), jobProbe, '--load', String(treeLimit)], treeLimit),
      asset_byte_limit: await quotaState(output),
    };
    return {control, launch: {exit_code: 0}, worker: observed, checks, asset_mediation: assetMediation,
      samples: {parallel_children: processSample, output_asset_bytes_attempted: byteSample, output_asset_bytes_observed: assetBytes},
      fixture_scope: 'NTFS workspace, explicit sibling deny, pre-existing aliases, TCP loopback and github.com:443'};
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}

async function quotaState(output) {
  const drive = parse(output).root.slice(0, 2);
  const tool = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/fsutil.exe');
  const query = await run(tool, ['quota', 'query', drive]).then(() => ({query_exit_code: 0}), error => ({
    query_exit_code: Number.isInteger(error.code) ? error.code : null,
    win32_error: Number(/\b(?:Error|错误)\s+(\d+)/i.exec((error.stdout ?? '') + '\n' + (error.stderr ?? '') + '\n' + error.message)?.[1]) || null,
  }));
  return check('NOT_RUN', {...query, reason: 'No dedicated output directory with a known enforced hard quota was supplied. The read-only fsutil query does not establish a per-directory quota.'});
}

async function environmentBinding(codex, version, result) {
  const files = [codex, process.execPath, script, fileURLToPath(new URL('./mxc-job-probe.cs', import.meta.url))];
  const digests = await Promise.all(files.map(async file => createHash('sha256').update(await readFile(file)).digest('hex')));
  const binding = {
    os_release: release(), architecture: process.arch, cli_version: version, node_version: process.version,
    codex_sha256: digests[0], node_sha256: digests[1], preflight_sha256: digests[2], job_probe_source_sha256: digests[3],
    policy: {backend: 'mxc', network_enabled: false, process_tree_limit: treeLimit, file_profile: 'gd_mxc_probe',
      include_managed_config: true, exfat_fixture: result.checks.outside_exfat?.status === 'PASS'},
  };
  return {...binding, environment_id: 'mxc-local-sha256:' + createHash('sha256').update(JSON.stringify(binding)).digest('hex'),
    scope: 'Local reproduction identity. No independent operator or production environment identity attested.'};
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
  const result = await sandboxChecks(codex, values['exfat-dir']);
  const environment = await environmentBinding(codex, version.trim(), result);
  const report = {kind: 'LOCAL_MXC_ISOLATION_PREFLIGHT', schema_version: 1, observed_at: new Date().toISOString(),
    main_base: head.trim(), cli: version.trim(), selected_backend: backend?.['sandbox backend'] ?? 'UNKNOWN',
    default_filesystem: backend?.['filesystem sandbox'] ?? 'UNKNOWN',
    environment, ...result,
    formal_status: 'BLOCKED', formal_trials: 0, formal_ready: false, model_calls: 0, windows_sandbox_used: false};
  const path = resolve(values.report ?? join(repository, 'output', 'mxc-preflight', 'mxc-' + Date.now() + '.json'));
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
  console.log(path);
  for (const [name, result] of Object.entries(report.checks)) console.log(result.status, name);
  console.log(report.asset_mediation.status, 'asset_mediation');
  if (report.launch.exit_code !== 0 || report.asset_mediation.status === 'FAIL'
    || Object.values(report.checks).some(result => result.status === 'FAIL')) process.exitCode = 1;
}

if (process.argv[2] === '--worker') await worker(JSON.parse(process.argv[3]));
else await main();
