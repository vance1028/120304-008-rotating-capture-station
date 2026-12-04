import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const WORKSPACE_ROOT = path.resolve(here, '..');

/**
 * 启动种子自带的合成设备站 tools/device-station.mjs（临时端口），
 * 通过其 GET /events 来件流核对设备事实，结束后关闭子进程。
 * 失败时由调用方回退到直接读取 inputs.json。
 */
export async function probeDeviceStation({ inputPath = path.join(WORKSPACE_ROOT, 'inputs.json'), timeoutMs = 8000 } = {}) {
  const serverPath = path.join(WORKSPACE_ROOT, 'tools', 'device-station.mjs');
  const child = spawn(process.execPath, [serverPath, inputPath, '0'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let settled = false;
  try {
    const rl = createInterface({ input: child.stdout });
    const portLine = await Promise.race([
      once(rl, 'line').then(([line]) => line),
      new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('device-station 启动超时')), timeoutMs);
        child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`device-station 提前退出 code=${code}`)); });
      }),
    ]);
    const { port } = JSON.parse(portLine);
    const base = `http://127.0.0.1:${port}`;
    const getStream = async (stream) => {
      const response = await fetch(`${base}/events?stream=${encodeURIComponent(stream)}&after=0&limit=1000`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error(`读取流 ${stream} 失败 HTTP ${response.status}`);
      return response.json();
    };
    const [plate, frames, rights, deliveries, release] = await Promise.all([
      getStream('plate'), getStream('frames'), getStream('rights'), getStream('deliveries'), getStream('release'),
    ]);
    settled = true;
    return {
      port,
      base,
      streams: {
        plate: plate.items.length,
        frames: frames.items.length,
        rights: rights.items.length,
        deliveries: deliveries.items.length,
        release: release.items.length,
      },
    };
  } finally {
    child.kill('SIGTERM');
    if (!settled) {
      try { child.kill('SIGKILL'); } catch { /* noop */ }
    }
    await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 1500))]);
  }
}
