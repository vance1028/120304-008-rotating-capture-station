#!/usr/bin/env node
/**
 * 本地取景交接与分发 · 合成现场演练入口
 * ------------------------------------
 *   node tools/handover-demo.mjs                # 跑两个分支，写 artifacts/handover
 *   node tools/handover-demo.mjs --branch 2     # 只跑指定分支（1 或 2）
 *   node tools/handover-demo.mjs --out <dir>    # 指定产物根目录
 *   node tools/handover-demo.mjs --no-device-probe
 *
 * 使用合成帧（SVG+PNG 静态帧），不生成/编辑视频。
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBranch } from '../src/engine.mjs';
import { auditDeviceInput } from '../src/device-audit.mjs';
import { probeDeviceStation, WORKSPACE_ROOT } from '../src/device-client.mjs';
import { writeRunArtifacts } from '../src/artifacts.mjs';
import { buildEvidence } from '../src/evidence.mjs';
import { formatDossierText, formatBeatIndex, formatRunTranscript } from '../src/report.mjs';

function parseArgs(argv) {
  const args = { branch: 'all', out: path.join(WORKSPACE_ROOT, 'artifacts', 'handover'), deviceProbe: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--branch') args.branch = argv[++i];
    else if (arg.startsWith('--branch=')) args.branch = arg.slice('--branch='.length);
    else if (arg === '--out') args.out = argv[++i];
    else if (arg.startsWith('--out=')) args.out = arg.slice('--out='.length);
    else if (arg === '--no-device-probe') args.deviceProbe = false;
    else if (arg === '--help' || arg === '-h') args.help = true;
  }
  return args;
}

function printHelp() {
  console.log(`用法: node tools/handover-demo.mjs [--branch all|1|2] [--out DIR] [--no-device-probe]`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { printHelp(); return; }

  const scenarioPath = path.join(WORKSPACE_ROOT, 'handover-scenario.json');
  const inputsPath = path.join(WORKSPACE_ROOT, 'inputs.json');
  const scenario = JSON.parse(await readFile(scenarioPath, 'utf-8'));
  const deviceInput = JSON.parse(await readFile(inputsPath, 'utf-8'));
  const deviceAudit = auditDeviceInput(deviceInput);

  let deviceProbe = null;
  if (args.deviceProbe) {
    try {
      deviceProbe = await probeDeviceStation({ inputPath: inputsPath });
      console.log(`[设备来件流] device-station 在线核对通过：${JSON.stringify(deviceProbe.streams)} @127.0.0.1:${deviceProbe.port}`);
    } catch (error) {
      console.log(`[设备来件流] 在线探测跳过（${error.message}），改用 inputs.json 直接审计`);
    }
  }

  const branchIndexes = args.branch === 'all'
    ? scenario.branches.map((_, i) => i)
    : [Number(args.branch) - 1];
  if (branchIndexes.some((i) => !Number.isInteger(i) || i < 0 || i >= scenario.branches.length)) {
    throw new Error(`--branch 必须是 1、2 或 all，收到 ${args.branch}`);
  }

  const results = [];
  for (const branchIndex of branchIndexes) {
    const run = runBranch(scenario, branchIndex, { deviceAudit });
    const outDir = path.join(args.out, run.branchId);
    const saved = await writeRunArtifacts(run, outDir, {
      // 其余证据 id（回执/凭据/取景/补注/单号）由 writer 按运行结果自动收集
      dossierIds: ['pre-a'],
    });
    results.push(run);
    console.log('\n' + formatRunTranscript(run));
    console.log(`\n[产物] ${saved.written.length} 个文件写入 ${outDir}`);
  }

  // 面向题面要求的两份证据查回（以分支二为主现场；若只跑分支一，则查分支一可用档案）
  const showcase = results.find((r) => r.branchIndex === 1) ?? results[0];
  console.log('\n' + formatDossierText(buildEvidence(showcase, 'B-s-21')));
  const jointEvidenceId = showcase.branchIndex === 1 ? 'take-26' : 'K-27-partial';
  console.log('\n' + formatDossierText(buildEvidence(showcase, jointEvidenceId)));
  console.log('\n' + formatDossierText(buildEvidence(showcase, 'pre-a')));

  if (results.length === 2) {
    console.log('\n' + formatBeatIndex(results, deviceAudit, deviceProbe));
    const index = {
      generatedBy: 'tools/handover-demo.mjs',
      scenario: 'handover-scenario.json',
      deviceSource: 'inputs.json (+ tools/device-station.mjs streams)',
      deviceProbe,
      branches: results.map((run) => ({
        branchId: run.branchId,
        ok: run.ok,
        expected: run.branchExpected,
        artifactDir: path.join(args.out, run.branchId),
        checks: { total: run.checks.length, failed: run.checks.filter((c) => !c.ok).map((c) => c.id) },
        receipts: run.state.receipts.map((r) => ({ id: r.id, recipient: r.recipient, at: r.at, kind: r.kind })),
        captures: run.state.captures.map((c) => ({ takeId: c.takeId, plate: c.plateId, frames: c.frames.map((f) => f.frameId) })),
        amendments: run.state.amendments.map((a) => ({ id: a.id, status: a.status, receivedAt: a.receivedAt, originalReceiptId: a.originalReceiptId })),
        schedule: run.state.scheduleDecisions,
      })),
      requiredBeats: {
        fixtureOccupyingReshoots: ['branch-2: take-26 joint [22,27]', 'branch-2: take-solo-35 solo [31,35]'],
        combinedReceptionToSameCustomer: 'branch-2: K-27-joint @27 (K)',
        postWithdrawalAnnotation: 'branch-2: AM-29-K-27-joint issued @28, received @29',
        nextOrderEntryAfterSupplement: 'branch-2: P requested @31, earliest/observed bind @36 after signed return @35',
        evidenceLookups: ['B-s-21 (independent preview)', 'take-26 / K-27-joint (joint catalog)'],
      },
    };
    await writeFile(path.join(args.out, 'index.json'), JSON.stringify(index, null, 2), 'utf-8');
    console.log(`\n[索引] ${path.join(args.out, 'index.json')}`);
  }

  const allOk = results.every((run) => run.ok);
  console.log(`\n演练完成：${results.map((r) => `${r.branchId}=${r.ok ? 'OK' : 'FAILED'}`).join('，')}。`);
  if (!allOk) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`演练失败：${error.stack ?? error.message}`);
  process.exit(1);
});
