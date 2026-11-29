import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {verifyBrowser} from './verify-browser.mjs';

const host = '127.0.0.1';
const probe = createServer();
probe.listen(0, host);
await once(probe, 'listening');
const {port} = probe.address();
const closed = once(probe, 'close');
probe.close();
await closed;

const origin = `http://${host}:${port}`;
const script = fileURLToPath(new URL('../tools/serve.mjs', import.meta.url));
const service = spawn(process.execPath, [script], {
  env: {...process.env, PORT: String(port)},
  stdio: ['ignore', 'pipe', 'inherit'],
  windowsHide: true,
});
const finished = new Promise(done => service.once('close', (code, signal) => done({code, signal})));
const stop = () => { if (service.pid && service.exitCode === null && service.signalCode === null) service.kill(); };
const controller = new AbortController();
let interrupted = 0;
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

const lines = createInterface({input: service.stdout});
let timer;
const started = new Promise((resolve, reject) => {
  service.once('error', reject);
  service.once('exit', (code, signal) => reject(new Error(`试玩服务启动中止 (${signal ?? code})`)));
  lines.on('line', line => {
    if (line === `Game Design Lab: ${origin}`) resolve();
  });
  timer = setTimeout(() => reject(new Error('试玩服务启动超时')), 5000);
});

try {
  await started;
  clearTimeout(timer);
  console.log(`试玩服务已启动 ${origin}`);
  const report = await verifyBrowser(origin, {signal: controller.signal});
  process.exitCode = interrupted || (report.passed === report.results.length ? 0 : 1);
} catch (error) {
  console.error(error.message);
  process.exitCode = interrupted || 1;
} finally {
  clearTimeout(timer);
  lines.close();
  stop();
  await finished;
  process.removeListener('exit', stop);
  process.removeListener('SIGINT', onInterrupt);
  process.removeListener('SIGTERM', onTerminate);
  console.log(`试玩服务已关闭 ${origin}`);
}
