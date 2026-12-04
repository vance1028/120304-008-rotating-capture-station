#!/usr/bin/env node
/**
 * 本地取景交接台 HTTP 服务
 *   node tools/handover-desk.mjs [handover-scenario.json] [port]
 * 默认读取仓库根的 handover-scenario.json 与 inputs.json，监听 127.0.0.1:8787；
 * 端口传 0 时由系统分配，启动后第一行输出 {"port":xxxx}。
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { handoverDesk } from '../src/desk.mjs';
import { WORKSPACE_ROOT } from '../src/device-client.mjs';

async function main() {
  const scenarioPath = process.argv[2] ?? path.join(WORKSPACE_ROOT, 'handover-scenario.json');
  const rawPort = process.argv[3] ?? '8787';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
  const scenario = JSON.parse(await readFile(scenarioPath, 'utf-8'));
  let deviceInput = null;
  try {
    deviceInput = JSON.parse(await readFile(path.join(WORKSPACE_ROOT, 'inputs.json'), 'utf-8'));
  } catch {
    deviceInput = null;
  }
  const server = handoverDesk({
    scenario,
    deviceInput,
    observe: (wire) => console.log(JSON.stringify({ wire })),
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(JSON.stringify({ port: server.address().port }));
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
