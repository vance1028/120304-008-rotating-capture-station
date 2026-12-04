import { mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { buildEvidence } from './evidence.mjs';

/** 去掉不可 JSON 序列化的帧字节包（文件单独落盘）。 */
export function sanitizeForJson(value) {
  return JSON.parse(JSON.stringify(value, (key, val) => {
    if (key === '_bundle') return undefined;
    if (Buffer.isBuffer(val)) return { __buffer: true, bytes: val.length };
    return val;
  }));
}

function packageDocument(run, receipt) {
  const capture = run.state.captures.find((c) => c.takeId === receipt.captureTakeId) ?? null;
  return {
    document: 'local-handover-preview-package',
    packageId: receipt.packageId,
    receiptId: receipt.id,
    kind: receipt.kind,
    recipient: receipt.recipient,
    deliveredAt: receipt.at,
    branchId: run.branchId,
    clip: receipt.clip,
    scope: receipt.scope,
    authorizationAtDelivery: receipt.authSnapshot,
    credentialRefs: receipt.credentialRefs,
    physicalEvidence: capture ? {
      takeId: capture.takeId,
      plateId: capture.plateId,
      plateKind: capture.plateKind,
      occupationId: capture.occupationId,
      interval: capture.interval,
      relativeMeasurement: capture.relativeMeasurement,
      cameraWitness: capture.cameraWitness,
    } : { lineage: 'incoming delivery fact', sourceEventHash: receipt.eventHash },
    frameArtifacts: receipt.frameArtifacts.map((frame) => ({
      ...frame,
      filePaths: {
        svg: path.join('frames', frame.files.svg),
        png: path.join('frames', frame.files.png),
      },
    })),
    integrity: {
      receiptRecordHash: receipt.recordHash,
      sourceEventHash: receipt.eventHash,
      ledgerChainOk: run.ledger.verify().ok,
    },
    note: '合成静态帧（SVG/PNG），无视频；帧哈希与交付当时授权快照绑定。',
  };
}

/**
 * 把一次分支运行的全部现场产物写到 outDir：
 *  frames/ 合成帧与清单、distribution/ 包裹与补注、evidence/ 查回档案、
 *  ledger.json 哈希台账、run-report.json 完整运行结果、device-audit.json。
 */
export async function writeRunArtifacts(run, outDir, { dossierIds = [] } = {}) {
  // 清掉上一次运行的同名产物，避免过期证据文件残留。
  await rm(outDir, { recursive: true, force: true });
  const dirs = {
    root: outDir,
    frames: path.join(outDir, 'frames'),
    distribution: path.join(outDir, 'distribution'),
    evidence: path.join(outDir, 'evidence'),
  };
  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir, { recursive: true })));
  const written = [];

  const write = async (relativePath, content) => {
    const full = path.join(outDir, relativePath);
    const data = Buffer.isBuffer(content)
      ? content
      : typeof content === 'string'
        ? content
        : JSON.stringify(content, null, 2);
    await writeFile(full, data);
    written.push(relativePath);
  };

  // 1) 合成帧字节 + 清单
  const manifest = [];
  for (const capture of run.state.captures) {
    for (const frame of capture.frames) {
      await write(path.join('frames', frame.files.svg), frame._bundle.svg);
      await write(path.join('frames', frame.files.png), frame._bundle.png);
      manifest.push({
        ...(await Promise.resolve(frameMetaForManifest(frame))),
        takeId: capture.takeId,
        plateId: capture.plateId,
        plateKind: capture.plateKind,
        occupationId: capture.occupationId,
        interval: capture.interval,
        relativeMeasurement: capture.relativeMeasurement,
      });
    }
  }
  await write(path.join('frames', 'frames-manifest.json'), {
    generatedBy: 'src/frames.mjs (deterministic synthetic still frames; no video)',
    count: manifest.length,
    frames: manifest,
  });

  // 2) 分发包裹 / 补注 / outbox
  for (const receipt of run.state.receipts) {
    await write(path.join('distribution', `${receipt.id}.package.json`), packageDocument(run, receipt));
  }
  for (const amendment of run.state.amendments) {
    await write(path.join('distribution', `${amendment.id}.addendum.json`), amendment);
  }
  await write(path.join('distribution', 'outbox.json'), {
    branchId: run.branchId,
    items: run.state.outbox,
  });

  // 3) 证据查回档案
  const ids = new Set(dossierIds);
  for (const receipt of run.state.receipts) {
    ids.add(receipt.id);
    for (const cred of receipt.credentialRefs) ids.add(cred);
  }
  for (const capture of run.state.captures) ids.add(capture.takeId);
  for (const amendment of run.state.amendments) ids.add(amendment.id);
  for (const decision of run.state.scheduleDecisions) ids.add(decision.order);
  for (const id of ids) {
    const dossier = buildEvidence(run, id);
    await write(path.join('evidence', `${id.replace(/[^A-Za-z0-9_-]+/g, '_')}.json`), dossier);
  }

  // 4) 台账与完整报告
  await write('ledger.json', {
    branchId: run.branchId,
    ok: run.ok,
    chainVerify: run.ledger.verify(),
    entries: run.ledger.entries,
    checks: run.checks,
    scheduleDecisions: run.state.scheduleDecisions,
    fixtureSegments: run.state.fixture.segments,
  });
  await write('run-report.json', sanitizeForJson(run));
  if (run.deviceAudit) await write('device-audit.json', run.deviceAudit);

  return { dir: outDir, written: written.sort() };
}

function frameMetaForManifest(frame) {
  return {
    frameId: frame.frameId,
    fileBase: frame.fileBase,
    angleLabel: frame.angleLabel,
    files: frame.files,
    svgSha256: frame.svgSha256,
    pngSha256: frame.pngSha256,
    width: frame.width,
    height: frame.height,
    scene: frame.scene,
  };
}
