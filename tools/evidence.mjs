#!/usr/bin/env node
/**
 * 证据查回 CLI
 *   node tools/evidence.mjs <id> [--branch 1|2] [--json]
 * 例：
 *   node tools/evidence.mjs B-s-21
 *   node tools/evidence.mjs take-26 --branch 2
 *   node tools/evidence.mjs K-27-joint --json
 *   node tools/evidence.mjs pre-a
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { runBranch } from '../src/engine.mjs';
import { auditDeviceInput } from '../src/device-audit.mjs';
import { buildEvidence, QUERYABLE_IDS } from '../src/evidence.mjs';
import { formatDossierText } from '../src/report.mjs';
import { WORKSPACE_ROOT } from '../src/device-client.mjs';

function parseArgs(argv) {
  const out = { id: null, branch: 2, json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--branch') out.branch = Number(argv[++i]);
    else if (arg.startsWith('--branch=')) out.branch = Number(arg.slice('--branch='.length));
    else if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else positional.push(arg);
  }
  out.id = positional[0] ?? null;
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.id) {
    console.log('用法: node tools/evidence.mjs <id> [--branch 1|2] [--json]');
    console.log(`可查回 id: ${QUERYABLE_IDS.join(', ')}`);
    return;
  }
  const scenario = JSON.parse(await readFile(path.join(WORKSPACE_ROOT, 'handover-scenario.json'), 'utf-8'));
  const deviceInput = JSON.parse(await readFile(path.join(WORKSPACE_ROOT, 'inputs.json'), 'utf-8'));
  const deviceAudit = auditDeviceInput(deviceInput);

  // 设备层 id 不依赖分支
  if (['pre-a', 'a1', 'buyer-A'].includes(args.id)) {
    const dossier = buildEvidence({ deviceAudit }, args.id);
    console.log(args.json ? JSON.stringify(dossier, null, 2) : formatDossierText(dossier));
    return;
  }

  const branchIndex = args.branch === 1 ? 0 : 1;
  const run = runBranch(scenario, branchIndex, { deviceAudit });
  const dossier = buildEvidence(run, args.id);
  if (args.json) {
    console.log(JSON.stringify(dossier, null, 2));
  } else {
    console.log(formatDossierText(dossier));
    if (dossier.found === false) process.exitCode = 2;
  }
  if (!run.ok) {
    console.error(`\n[警告] ${run.branchId} 存在未通过核对项：${run.checks.filter((c) => !c.ok).map((c) => c.id).join(', ')}`);
  }
}

main().catch((error) => {
  console.error(error.stack ?? error.message);
  process.exit(1);
});
