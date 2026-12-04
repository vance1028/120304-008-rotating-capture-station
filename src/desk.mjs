import { createServer } from 'node:http';
import { runBranch } from './engine.mjs';
import { auditDeviceInput } from './device-audit.mjs';
import { buildEvidence } from './evidence.mjs';

function json(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readCommand(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 64 * 1024) throw new Error('消息过长');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.id !== 'string' || !value.id || !Object.hasOwn(value, 'data')) {
    throw new Error('命令需要 id 与 data');
  }
  return value;
}

/**
 * 本地取景交接台 HTTP 服务。
 *  - GET  /health
 *  - GET  /streams                         剧本可读取的来件流清单
 *  - GET  /events?stream=&after=&limit=    与 device-station 相同的偏移分页协议
 *  - GET  /runs                            两个分支的运行摘要（懒执行并缓存）
 *  - GET  /runs/:branch/ledger             分支完整台账/核对
 *  - GET  /evidence?id=&branch=2           证据查回档案
 *  - POST /commands  {id,data}             传输收讫 202；业务结果走 GET /commands/:id
 *  - GET  /commands/:id
 */
export function handoverDesk({ scenario, deviceInput, observe = () => {} }) {
  const deviceAudit = deviceInput ? auditDeviceInput(deviceInput) : null;
  const runCache = new Map();
  const commands = new Map();

  const getRun = (branchNumber) => {
    const index = Number(branchNumber) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= scenario.branches.length) {
      throw new Error(`分支必须是 1..${scenario.branches.length}`);
    }
    if (!runCache.has(index)) runCache.set(index, runBranch(scenario, index, { deviceAudit }));
    return runCache.get(index);
  };

  const streams = {
    prefix: scenario.prefix,
    commonFollowup: scenario.commonFollowup,
    'branch-1-observed': scenario.branches[0].observed,
    'branch-2-observed': scenario.branches[1].observed,
  };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (request.method === 'GET' && pathname === '/health') {
        json(response, 200, { ok: true, service: 'handover-desk', branches: scenario.branches.length });
        return;
      }

      if (request.method === 'GET' && pathname === '/streams') {
        json(response, 200, { streams: Object.fromEntries(Object.entries(streams).map(([name, items]) => [name, items.length])) });
        return;
      }

      if (request.method === 'GET' && pathname === '/events') {
        const stream = url.searchParams.get('stream');
        const rawAfter = url.searchParams.get('after') ?? '0';
        const rawLimit = url.searchParams.get('limit') ?? '50';
        const events = streams[stream];
        const after = Number(rawAfter);
        const limit = Number(rawLimit);
        if (!Array.isArray(events) || !/^[0-9]+$/.test(rawAfter) || !/^[0-9]+$/.test(rawLimit)
          || !Number.isSafeInteger(after) || after > events.length || limit < 1 || limit > 1000) {
          json(response, 400, { error: '无法读取此来件流' });
          return;
        }
        const items = events.slice(after, after + limit).map((event, index) => ({ offset: after + index, event }));
        const next = after + items.length;
        json(response, 200, { stream, items, next, complete: next === events.length });
        return;
      }

      if (request.method === 'GET' && pathname === '/runs') {
        const summary = scenario.branches.map((branch, i) => {
          const run = getRun(i + 1);
          return {
            branch: i + 1,
            branchId: run.branchId,
            ok: run.ok,
            expected: branch.expected,
            checks: { total: run.checks.length, failed: run.checks.filter((c) => !c.ok).map((c) => c.id) },
            receipts: run.state.receipts.map((r) => ({ id: r.id, recipient: r.recipient, at: r.at })),
            schedule: run.state.scheduleDecisions,
          };
        });
        json(response, 200, { runs: summary });
        return;
      }

      const ledgerMatch = pathname.match(/^\/runs\/(\d+)\/ledger$/);
      if (request.method === 'GET' && ledgerMatch) {
        const run = getRun(ledgerMatch[1]);
        json(response, 200, {
          branchId: run.branchId, ok: run.ok, chainVerify: run.ledger.verify(),
          checks: run.checks, ledger: run.ledger.entries,
          scheduleDecisions: run.state.scheduleDecisions, fixtureSegments: run.state.fixture.segments,
        });
        return;
      }

      if (request.method === 'GET' && pathname === '/evidence') {
        const id = url.searchParams.get('id');
        const branch = Number(url.searchParams.get('branch') ?? '2');
        if (!id) { json(response, 400, { error: '需要 id 参数' }); return; }
        const run = getRun(branch);
        json(response, 200, buildEvidence(run, id));
        return;
      }

      const commandMatch = pathname.match(/^\/commands\/([^/]+)$/);
      if (request.method === 'GET' && commandMatch) {
        const command = commands.get(commandMatch[1]);
        if (!command) { json(response, 404, { error: '命令不存在' }); return; }
        json(response, 200, command);
        return;
      }

      if (request.method === 'POST' && pathname === '/commands') {
        const wire = await readCommand(request);
        observe(wire);
        const record = { id: wire.id, data: wire.data, status: 'received', result: null, error: null, at: Date.now() };
        commands.set(wire.id, record);
        json(response, 202, { kind: 'received', id: wire.id });
        // 业务办理异步执行；传输 202 仅代表收讫。
        setImmediate(() => {
          try {
            const op = wire.data?.op;
            if (op === 'run') {
              const run = getRun(wire.data.branch ?? 2);
              record.status = 'done';
              record.result = { ok: run.ok, branchId: run.branchId, checkCount: run.checks.length };
            } else if (op === 'evidence') {
              const run = getRun(wire.data.branch ?? 2);
              record.status = 'done';
              record.result = buildEvidence(run, wire.data.id);
            } else {
              record.status = 'unsupported';
              record.error = `未知 op: ${op}`;
            }
          } catch (error) {
            record.status = 'error';
            record.error = error.message;
          }
        });
        return;
      }

      json(response, 404, { error: '地址不存在' });
    } catch (error) {
      json(response, 400, { error: error.message });
    }
  });

  return server;
}
