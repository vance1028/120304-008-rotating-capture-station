import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runBranch, redeliverReceipt } from '../src/engine.mjs';
import { buildEvidence } from '../src/evidence.mjs';
import { auditDeviceInput } from '../src/device-audit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scenario = JSON.parse(await readFile(path.join(root, 'handover-scenario.json'), 'utf-8'));
const deviceInput = JSON.parse(await readFile(path.join(root, 'inputs.json'), 'utf-8'));
const deviceAudit = auditDeviceInput(deviceInput);

const run1 = runBranch(scenario, 0, { deviceAudit });
const run2 = runBranch(scenario, 1, { deviceAudit });

function parsePngStructure(buffer) {
  assert.deepEqual(buffer.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'PNG 签名');
  let offset = 8;
  let ihdr = null;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colorType: data[9] };
    if (type === 'IDAT') idat.push(data);
    offset += 12 + length;
  }
  assert.ok(ihdr, '包含 IHDR');
  assert.equal(ihdr.depth, 8);
  assert.equal(ihdr.colorType, 6, 'RGBA');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  assert.equal(raw.length, ihdr.height * (1 + ihdr.width * 4), 'IDAT 解压后扫描行长度正确');
  return ihdr;
}

test('两个分支都完整办理且全部核对通过、哈希台账完整', () => {
  for (const run of [run1, run2]) {
    assert.equal(run.ok, true, `${run.branchId} 应无失败核对：${run.checks.filter((c) => !c.ok).map((c) => c.id + ':' + c.title).join('; ')}`);
    assert.equal(run.chainVerify.ok, true);
    assert.equal(run.ledger.verify().ok, true);
    const expectedCount = scenario.prefix.length + scenario.commonFollowup.length
      + scenario.branches[run.branchIndex].observed.length;
    assert.equal(run.timeline.events.length, expectedCount, 'prefix 对象事件 + common/observed 元组全部归一化');
  }
});

test('分支一（改约兜底）：F 按期实领独立预览，K 按既有授权收部分，P 于 31 进场', () => {
  const S = run1.state;
  const fReceipt = S.receipts.find((r) => r.id === 'F-26-solo');
  assert.ok(fReceipt, 'F 在 t=26 收到 B-s-21');
  assert.equal(fReceipt.at, 26);
  assert.deepEqual(fReceipt.credentialRefs, ['B-s-21']);
  assert.equal(fReceipt.authSnapshot[0].stateAtDelivery, 'active-at-delivery');
  const soloCapture = S.captures.find((c) => c.takeId === 'take-solo-26');
  assert.equal(soloCapture.plateId, 'single-b');
  assert.equal(soloCapture.frames.length, 1);
  assert.equal(soloCapture.frames[0].angleLabel, 'B:right');

  const kPartial = S.receipts.find((r) => r.id === 'K-27-partial');
  assert.ok(kPartial);
  assert.equal(kPartial.at, 27);
  assert.deepEqual(kPartial.scope, ['A:left']);
  assert.equal(kPartial.authSnapshot[0].id, 'A-j-21');
  assert.equal(kPartial.authSnapshot[0].stateAtDelivery, 'active-at-delivery');

  const amendment = S.amendments.find((a) => a.id === 'AM-29-joint-thread');
  assert.ok(amendment, '分支一为联合目录线程生成补注');
  assert.equal(amendment.status, 'received');
  assert.equal(amendment.receivedAt, 29);
  assert.equal(amendment.originalReceiptId, null);

  const decision = S.scheduleDecisions.find((d) => d.order === 'P');
  assert.equal(decision.earliestEntryAt, 31);
  assert.equal(decision.observedBindAt, 31);
  assert.equal(decision.matchesObserved, true);

  const pBind = S.fixture.segments.find((s) => s.occupant === 'P');
  assert.equal(pBind.startAt, 31);
  assert.equal(pBind.context.originalReceipt, 'K-27-partial');
});

test('分支二（同意改期+联合实拍）：两次占夹具补拍、K 一次组合接收、领后补注、P 于 36 进场', () => {
  const S = run2.state;

  // 原收件人 F 的改期确认先于第一轮占用
  const consent = S.consents.find((c) => c.id === 'CONS-F-reschedule-22');
  assert.ok(consent);
  assert.equal(consent.originalRecipient, 'F');
  assert.deepEqual(consent.window, [31, 36]);

  // 补拍①：联合合拍轮
  const jointOcc = S.fixture.segments.find((s) => s.occupant === 'joint');
  assert.equal(jointOcc.startAt, 22);
  assert.equal(jointOcc.endAt, 27);
  const take26 = S.captures.find((c) => c.takeId === 'take-26');
  assert.equal(take26.plateId, 'relative-ab');
  assert.equal(take26.plateKind, 'relative-double');
  assert.deepEqual(take26.frames.map((f) => f.angleLabel).sort(), ['A:left', 'B:right']);
  assert.equal(take26.relativeMeasurement.measuredFrom, 'take-26');
  for (const frame of take26.frames) {
    const ihdr = parsePngStructure(frame._bundle.png);
    assert.equal(ihdr.width, frame.width);
    assert.ok(/^[0-9a-f]{64}$/.test(frame.pngSha256));
    assert.ok(/^[0-9a-f]{64}$/.test(frame.svgSha256));
    assert.match(frame._bundle.svg, /relative-ab|single-b/);
  }

  // 一次面向同一客商 K 的组合接收，交付时双授权有效
  const jointReceipt = S.receipts.find((r) => r.id === 'K-27-joint');
  assert.ok(jointReceipt);
  assert.equal(jointReceipt.recipient, 'K');
  assert.equal(jointReceipt.at, 27);
  assert.deepEqual(jointReceipt.credentialRefs, ['A-j-21', 'B-j-22']);
  assert.deepEqual(jointReceipt.authSnapshot.map((a) => a.stateAtDelivery), ['active-at-delivery', 'active-at-delivery']);
  assert.deepEqual(jointReceipt.frameArtifacts.map((f) => f.takeId), ['take-26', 'take-26']);

  // 撤回只及 B-j-22
  const authB = S.auths.find((a) => a.id === 'B-j-22');
  const authA = S.auths.find((a) => a.id === 'A-j-21');
  const authSolo = S.auths.find((a) => a.id === 'B-s-21');
  assert.equal(authB.withdrawnAt, 28);
  assert.equal(authA.withdrawnAt, null);
  assert.equal(authSolo.withdrawnAt, null);

  // 实际补注：针对原回执、范围差异、原哈希不变、t29 签领
  const am = S.amendments.find((a) => a.id === 'AM-29-K-27-joint');
  assert.ok(am);
  assert.equal(am.issuedAt, 28);
  assert.equal(am.receivedAt, 29);
  assert.equal(am.status, 'received');
  assert.equal(am.originalReceiptId, 'K-27-joint');
  assert.equal(am.originalReceiptHash, jointReceipt.recordHash);
  const removed = am.changes.find((c) => c.op === 'withdraw-scope-annotation');
  assert.deepEqual(removed.removedScopes, ['B:right']);
  const retained = am.changes.find((c) => c.op === 'retain-scope');
  assert.deepEqual(retained.scopes, ['A:left']);
  assert.ok(S.outbox.some((o) => o.id === 'DLV-AM-29-K-27-joint'));
  assert.equal(S.outbox.find((o) => o.id === 'DLV-AM-29-K-27-joint').status, 'received-by-recipient');

  // 补拍②：改期后的独立预览轮，F 实领
  const soloOcc = S.fixture.segments.find((s) => s.occupant === 'solo');
  assert.equal(soloOcc.startAt, 31);
  assert.equal(soloOcc.endAt, 35);
  assert.equal(soloOcc.releaseMode, 'signed-return');
  const soloCapture = S.captures.find((c) => c.takeId === 'take-solo-35');
  assert.equal(soloCapture.plateId, 'single-b');
  const fReceipt = S.receipts.find((r) => r.id === 'F-35-solo');
  assert.ok(fReceipt);
  assert.equal(fReceipt.at, 35);
  assert.equal(fReceipt.authSnapshot[0].stateAtDelivery, 'active-at-delivery');
  const promise = S.promises.find((p) => p.id === 'B-s-21');
  assert.equal(promise.status, 'delivered');
  assert.equal(promise.deliveryReceiptId, 'F-35-solo');

  // 新单 P 在夹具 signed-return 之后的下一刻度进场
  const decision = S.scheduleDecisions.find((d) => d.order === 'P');
  assert.equal(decision.requestedAt, 31);
  assert.equal(decision.earliestEntryAt, 36);
  assert.equal(decision.observedBindAt, 36);
  assert.equal(decision.matchesObserved, true);
  assert.deepEqual(decision.gate.filter((g) => g.includes('占满')), [
    't=31 夹具被其他占用段占满', 't=32 夹具被其他占用段占满', 't=33 夹具被其他占用段占满',
    't=34 夹具被其他占用段占满', 't=35 夹具被其他占用段占满',
  ]);
  const pOcc = S.fixture.segments.find((s) => s.occupant === 'P');
  assert.equal(pOcc.startAt, 36);
});

test('容量与底板互斥不变量：第一窗口一轮；一个画面不兑现两份原约', () => {
  for (const run of [run1, run2]) {
    const rig = scenario.slots.find((s) => s.id === 'rig');
    const rounds = run.state.fixture.segments.filter((s) => s.startAt >= rig.usableSpan[0] && s.startAt <= rig.usableSpan[1]);
    assert.ok(rounds.length <= rig.rounds, '交稿前窗口只够一轮');
    const wrongPlate = run.state.captures.some((c) =>
      (c.slot === 'solo' && c.plateId !== 'single-b')
      || ((c.slot === 'joint') && c.plateId !== 'relative-ab'));
    assert.equal(wrongPlate, false);
    const overlapCheck = run.checks.find((c) => c.id === 'fixture-no-overlap');
    assert.equal(overlapCheck.ok, true);
    const capacityCheck = run.checks.find((c) => c.id.startsWith('one-round'));
    assert.equal(capacityCheck.ok, true);
    const mutualCheck = run.checks.find((c) => c.id === 'one-frame-cannot-serve-both-contracts');
    assert.equal(mutualCheck.ok, true);
  }
});

test('证据查回：B-s-21 独立预览档案含当时授权与单件底板实物依据', () => {
  const dossier = buildEvidence(run2, 'B-s-21');
  assert.equal(dossier.found, true);
  assert.equal(dossier.kind, 'delivered-independent-preview');
  assert.equal(dossier.delivery.receiptId, 'F-35-solo');
  assert.equal(dossier.authorizationAtDelivery[0].stateAtDelivery, 'active-at-delivery');
  assert.equal(dossier.authorizationChain.rescheduleConsent.window.join(','), '31,36');
  assert.equal(dossier.physicalBasis.contractualSetup.requiredBaseplate, 'single-b');
  assert.equal(dossier.physicalBasis.capture.takeId, 'take-solo-35');
  assert.equal(dossier.physicalBasis.capture.frames[0].angleLabel, 'B:right');
  assert.match(dossier.physicalBasis.fixtureOccupation.facts, /actual-fixture-bind/);
  assert.equal(dossier.integrity.ledgerChainOk, true);

  const d1 = buildEvidence(run1, 'B-s-21');
  assert.equal(d1.delivery.receiptId, 'F-26-solo');
  assert.equal(d1.delivery.deliveredAt, 26);
  assert.equal(d1.authorizationChain.rescheduleConsent, null, '分支一未改期');
});

test('证据查回：take-26 联合取景档案可重放交付当时双授权与同场景实物', () => {
  const dossier = buildEvidence(run2, 'take-26');
  assert.equal(dossier.kind, 'joint-catalog-capture-evidence');
  assert.equal(dossier.capture.plateId, 'relative-ab');
  assert.equal(dossier.capture.frames.length, 2);
  assert.equal(dossier.reception.receiptId, 'K-27-joint');
  assert.deepEqual(dossier.authorizationAtDelivery.map((a) => a.id), ['A-j-21', 'B-j-22']);
  assert.ok(dossier.authorizationAtDelivery.every((a) => a.stateAtDelivery === 'active-at-delivery'));
  assert.equal(dossier.authorizationCurrent.find((a) => a.id === 'B-j-22').status, 'withdrawn');
  assert.equal(dossier.withdrawalAndAmendment.amendmentId, 'AM-29-K-27-joint');
  assert.equal(dossier.physicalBasis.fixtureOccupation.interval[1], 27);
  assert.ok(dossier.deviceStreamCrossCheck.closedTriggerChains.includes('plate-f'));

  const kReceiptDossier = buildEvidence(run2, 'K-27-joint');
  assert.equal(kReceiptDossier.kind, 'joint-catalog-capture-evidence');
  assert.equal(kReceiptDossier.reception.receiptId, 'K-27-joint');
  assert.equal(kReceiptDossier.withdrawalAndAmendment.amendmentId, 'AM-29-K-27-joint');
});

test('设备流审计：触发链对照与 A 方旧独立预览 pre-a 查回（含待补 45°）', () => {
  const closed = deviceAudit.triggerChains.find((c) => c.plate === 'plate-f');
  assert.equal(closed.verdict, 'closed');
  assert.equal(closed.frame, 'f3');
  const open = deviceAudit.triggerChains.find((c) => c.plate === 'plate-b');
  assert.equal(open.verdict, 'open');
  const preA = buildEvidence({ deviceAudit }, 'pre-a');
  assert.equal(preA.found, true);
  assert.equal(preA.kind, 'already-delivered-independent-preview');
  assert.equal(preA.delivery.recipient, 'buyer-A');
  assert.deepEqual(preA.pendingAngles, [45]);
  assert.ok(preA.conclusion.includes('待补'));
});

test('改交能力：对已领回执可实际生成新版本改交包裹且原记录保留', () => {
  const outboxBefore = run2.state.outbox.length;
  const item = redeliverReceipt(run2, 'K-27-joint', '授权范围补注后应客人要求重新交付完整帧包');
  assert.equal(item.id, 'DLV-K-27-joint-RD1');
  assert.equal(item.kind, 'redelivery-package');
  assert.equal(run2.state.outbox.length, outboxBefore + 1);
  const receipt = run2.state.receipts.find((r) => r.id === 'K-27-joint');
  assert.equal(receipt.redeliveries.length, 1);
  assert.equal(run2.ledger.verify().ok, true);
});

test('证据 CLI（--json）可独立查回 take-26', { timeout: 20000 }, async () => {
  const script = path.join(root, 'tools', 'evidence.mjs');
  const child = spawn(process.execPath, [script, 'take-26', '--branch', '2', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, `evidence CLI 退出码 ${code}: ${stderr}`);
  const dossier = JSON.parse(stdout);
  assert.equal(dossier.found, true);
  assert.equal(dossier.kind, 'joint-catalog-capture-evidence');
  assert.equal(dossier.reception.receiptId, 'K-27-joint');
});

test('演示 CLI 端到端：临时目录产出帧、包裹、补注与索引', { timeout: 90000 }, async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'handover-demo-'));
  t.after(async () => { await rm(tmp, { recursive: true, force: true }); });
  const script = path.join(root, 'tools', 'handover-demo.mjs');
  const child = spawn(process.execPath, [script, '--out', tmp, '--no-device-probe'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0, `demo 退出码 ${code}: ${stderr}`);

  const png = await readFile(path.join(tmp, 'branch-2', 'frames', 'take-26-A-left.png'));
  parsePngStructure(png);
  const addendum = JSON.parse(await readFile(path.join(tmp, 'branch-2', 'distribution', 'AM-29-K-27-joint.addendum.json'), 'utf-8'));
  assert.equal(addendum.originalReceiptId, 'K-27-joint');
  const index = JSON.parse(await readFile(path.join(tmp, 'index.json'), 'utf-8'));
  assert.equal(index.branches[0].ok, true);
  assert.equal(index.branches[1].ok, true);
  assert.equal(index.requiredBeats.nextOrderEntryAfterSupplement.includes('@36'), true);
});

test('交接台 HTTP：来件流分页、证据查询与命令收讫/办理', { timeout: 20000 }, async (t) => {
  const desk = path.join(root, 'tools', 'handover-desk.mjs');
  const scenarioPath = path.join(root, 'handover-scenario.json');
  const child = spawn(process.execPath, [desk, scenarioPath, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const rl = createInterface({ input: child.stdout });
  t.after(async () => { child.kill('SIGTERM'); await once(child, 'exit').catch(() => {}); });
  const { port } = JSON.parse((await once(rl, 'line')).at(0));
  const base = `http://127.0.0.1:${port}`;

  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const page = await (await fetch(`${base}/events?stream=prefix&after=0&limit=1`)).json();
  assert.deepEqual(page.items, [{ offset: 0, event: scenario.prefix[0] }]);
  assert.equal(page.complete, false);

  const evidence = await (await fetch(`${base}/evidence?id=B-s-21&branch=2`)).json();
  assert.equal(evidence.found, true);
  assert.equal(evidence.delivery.receiptId, 'F-35-solo');

  const submitted = await fetch(`${base}/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'desk-cmd-1', data: { op: 'run', branch: 2 } }),
  });
  assert.equal(submitted.status, 202);
  assert.deepEqual(await submitted.json(), { kind: 'received', id: 'desk-cmd-1' });

  let command;
  for (let i = 0; i < 50; i += 1) {
    command = await (await fetch(`${base}/commands/desk-cmd-1`)).json();
    if (command.status === 'done') break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(command.status, 'done');
  assert.equal(command.result.ok, true);

  const runs = await (await fetch(`${base}/runs`)).json();
  assert.equal(runs.runs[1].schedule[0].earliestEntryAt, 36);
});
