import { buildDevicePreviewDossier } from './device-audit.mjs';

/**
 * 证据查回：给定一个凭据 / 回执 / 取景号 / 补注号 / 拍摄单号，
 * 从事件台账重放出“交付当时”的授权状态与实物依据，而不是用当前状态倒推。
 */

export const QUERYABLE_IDS = [
  'B-s-21', 'F-26-solo', 'F-35-solo',
  'take-26', 'K-27-joint', 'K-27-partial', 'K-17-old-joint',
  'A-j-21', 'B-j-22', 'AM-29-K-27-joint', 'AM-29-joint-thread', 'P',
  'pre-a', 'a1',
];

function integrity(run) {
  return {
    ledgerChainOk: run.ledger.verify().ok,
    ledgerEntries: run.ledger.entries.length,
    failedChecks: run.checks.filter((c) => !c.ok).map((c) => c.id),
  };
}

function fixtureSegmentFor(run, occupationId, occupant) {
  const S = run.state;
  return S.fixture.segments.find((seg) => seg.id === occupationId)
    ?? S.fixture.segments.filter((seg) => seg.occupant === occupant).at(-1)
    ?? null;
}

function captureForReceipt(run, receipt) {
  if (receipt.captureTakeId) return run.state.captures.find((c) => c.takeId === receipt.captureTakeId) ?? null;
  return run.state.captures.find((c) => c.frames.some((f) => receipt.frameArtifacts.some((m) => m.frameId === f.frameId))) ?? null;
}

function frameMetas(capture) {
  return capture ? capture.frames.map((f) => ({
    frameId: f.frameId,
    fileBase: f.fileBase,
    angleLabel: f.angleLabel,
    files: f.files,
    svgSha256: f.svgSha256,
    pngSha256: f.pngSha256,
  })) : [];
}

function deviceCrossCheck(run) {
  const audit = run.deviceAudit;
  if (!audit) return null;
  return {
    source: audit.source,
    closedTriggerChains: audit.summary.closedTriggerChains,
    openTriggerChains: audit.summary.openTriggerChains,
    note: '设备来件流（cameras/plate/frames/sync/rights）与交接层夹具 T 占用流互为独立事实；R/45° 闭合触发链与本演练 B:right 的 45° 装夹定向同构。',
  };
}

/** B-s-21 独立预览档案（分支一 F-26-solo / 分支二 F-35-solo）。 */
function independentPreviewDossier(run, queryId) {
  const S = run.state;
  const receipts = S.receipts.filter((r) => r.credentialRefs.includes('B-s-21'));
  const receipt = receipts.at(-1) ?? S.receipts.find((r) => r.id === queryId) ?? null;
  const promise = S.promises.find((p) => p.id === 'B-s-21') ?? null;
  const scopeGrant = S.scopeGrants.find((g) => g.owner === 'B' && g.allowed.includes('private-preview')) ?? null;
  const reschedule = S.consents.find((c) => c.id === promise?.consentId)
    ?? S.consents.find((c) => c.kind === 'delivery-reschedule') ?? null;
  const capture = receipt ? captureForReceipt(run, receipt) : S.captures.find((c) => c.slot === 'solo') ?? null;
  const segment = capture ? fixtureSegmentFor(run, capture.occupationId, 'solo') : null;
  const otherWithdrawal = S.auths.find((a) => a.id === 'B-j-22') ?? null;

  return {
    query: queryId,
    found: true,
    kind: 'delivered-independent-preview',
    title: '已交独立预览 B-s-21：B 档商品 → 指定客人 F（约定单件标准底板 single-b）',
    branchId: run.branchId,
    answer: [
      `独立预览凭据 B-s-21 于 t=${receipt?.at ?? promise?.at} 对收件人 F ${receipt ? '完成领取' : '已约定'}；`,
      `授权基础是 t=${scopeGrant?.at ?? 21} 的 private-preview 范围授权与 t=${promise?.at ?? 21} 的具体预览约定（装夹证据 ${promise?.setupProof ?? 'setup-j-21'}，底板 ${promise?.plateId ?? 'single-b'}）。`,
      reschedule ? `因第一轮夹具让给联合目录，原收件人 F 于 t=${reschedule.at} 签署改期窗口 [${reschedule.window.join(',')}]，实际于 t=${receipt?.at} 交付，符合“改到下一轮须由原收件人确认”。` : '未发生改期，在原期限 t=27 前交付。',
      `t=28 收回的是 B-j-22（B 对 K 的联合私享 B:right），与 B-s-21 对 F 的独立预览是不同授权，撤回不波及本件。`,
    ].join(''),
    delivery: receipt ? {
      receiptId: receipt.id,
      kind: receipt.kind,
      recipient: receipt.recipient,
      deliveredAt: receipt.at,
      packageId: receipt.packageId,
      scope: receipt.scope,
      status: receipt.status,
      sourceEventHash: receipt.eventHash,
      recordHash: receipt.recordHash,
      redeliveries: receipt.redeliveries,
    } : null,
    authorizationAtDelivery: receipt?.authSnapshot ?? null,
    authorizationChain: {
      scopeGrant: scopeGrant ? { id: scopeGrant.id, owner: scopeGrant.owner, scope: scopeGrant.allowed, at: scopeGrant.at } : null,
      previewCredential: promise ? {
        id: promise.id, owner: promise.owner, grantee: promise.recipient, at: promise.at,
        plate: promise.plateId, setupProof: promise.setupProof, status: promise.status,
        rescheduleWindow: promise.rescheduleWindow, consentId: promise.consentId,
      } : null,
      rescheduleConsent: reschedule ? {
        id: reschedule.id, originalRecipient: reschedule.originalRecipient, window: reschedule.window, at: reschedule.at, signed: reschedule.signed,
      } : null,
      unaffectedByWithdrawal: otherWithdrawal ? {
        withdrawnCredential: otherWithdrawal.id, withdrawnAt: otherWithdrawal.withdrawnAt,
        scopes: [otherWithdrawal.segment], principle: '撤回只影响相应授权',
      } : null,
    },
    physicalBasis: {
      contractualSetup: { slot: 'solo', requiredBaseplate: 'single-b', angles: ['B:right'], rule: '独立预览只用单件标准底板；定向由实物装夹决定' },
      setupProof: promise?.setupProof ?? null,
      capture: capture ? {
        takeId: capture.takeId, plateId: capture.plateId, plateKind: capture.plateKind,
        capturedAt: capture.at, occupationId: capture.occupationId, interval: capture.interval,
        cameraWitness: capture.cameraWitness, frames: frameMetas(capture),
        mountBasis: capture.mountBasis,
      } : null,
      fixtureOccupation: segment ? {
        occupationId: segment.id, rig: segment.rig, occupant: segment.occupant,
        interval: [segment.startAt, segment.endAt], releaseMode: segment.releaseMode,
        facts: 'actual-fixture-bind/in-use → actual-fixture-release/return（夹具事实流）',
      } : null,
      factStreamSeparation: '夹具 T 在位/占用来自夹具事件流；样品装夹、45° 定向与帧哈希来自底板/取景事实流，两者独立提供、在取景记录处交叉引用。',
    },
    integrity: integrity(run),
    deviceStreamCrossCheck: deviceCrossCheck(run),
  };
}

/** take-26 / K-27-joint 联合目录取景证据档案。 */
function jointTakeDossier(run, queryId) {
  const S = run.state;
  const capture = S.captures.find((c) => c.takeId === 'take-26')
    ?? S.captures.find((c) => c.slot === 'joint') ?? null;
  const receipt = S.receipts.find((r) => r.id === 'K-27-joint')
    ?? S.receipts.find((r) => r.captureTakeId === capture?.takeId) ?? null;
  const segment = capture ? fixtureSegmentFor(run, capture.occupationId, 'joint') : null;
  const amendment = receipt ? S.amendments.find((a) => a.originalReceiptId === receipt.id) ?? null : null;
  const authB = S.auths.find((a) => a.id === 'B-j-22') ?? null;
  const authA = S.auths.find((a) => a.id === 'A-j-21') ?? null;

  return {
    query: queryId,
    found: true,
    kind: 'joint-catalog-capture-evidence',
    title: '联合目录取景证据 take-26：A:left 与 B:right 在同一已装夹场景、同一次相对位置量取',
    branchId: run.branchId,
    answer: [
      `联合取景 take-26 于 t=26 取得 matched-angle-proof：两件样品同时装入另一块底板 relative-ab，`,
      `A:left 与 B:right 两帧来自同一 proven mounted scene，相对量取 ${capture?.relativeMeasurement?.spanMm ?? 120}mm 一次完成；`,
      receipt ? `客商 K 于 t=${receipt.at} 一次组合领取 ${receipt.id}，交付当时 A-j-21（A）与 B-j-22（B）两份共同引用授权均有效。` : '本分支未发生组合领取（走改约兜底分支）。',
      authB?.withdrawnAt != null
        ? `B 于 t=${authB.withdrawnAt} 收回 B-j-22（发生在领件之后），系统已实际办理补注 ${amendment?.id ?? ''}：标注撤回范围 B:right、保留 A:left，原回执哈希不变。`
        : '本分支时间线中 B-j-22 未被撤回。',
    ].join(''),
    capture: capture ? {
      takeId: capture.takeId,
      slot: capture.slot,
      plateId: capture.plateId,
      plateKind: capture.plateKind,
      capturedAt: capture.at,
      proofKind: capture.proofKind,
      occupationId: capture.occupationId,
      interval: capture.interval,
      relativeMeasurement: capture.relativeMeasurement,
      cameraWitness: capture.cameraWitness,
      frames: frameMetas(capture),
    } : null,
    reception: receipt ? {
      receiptId: receipt.id, recipient: receipt.recipient, at: receipt.at, packageId: receipt.packageId,
      credentialRefs: receipt.credentialRefs, scope: receipt.scope, status: receipt.status,
      extraEvidence: receipt.extraEvidence, recordHash: receipt.recordHash, eventHash: receipt.eventHash,
    } : null,
    authorizationAtDelivery: receipt?.authSnapshot ?? [
      ...(authA ? [{ id: authA.id, owner: authA.owner, grantee: authA.grantee, segment: authA.segment, grantedAt: authA.at, withdrawnAt: authA.withdrawnAt, stateAtDelivery: 'no-reception-in-branch' }] : []),
      ...(authB ? [{ id: authB.id, owner: authB.owner, grantee: authB.grantee, segment: authB.segment, grantedAt: authB.at, withdrawnAt: authB.withdrawnAt, stateAtDelivery: 'no-reception-in-branch' }] : []),
    ],
    authorizationCurrent: [authA, authB].filter(Boolean).map((a) => ({
      id: a.id, owner: a.owner, segment: a.segment, at: a.at,
      status: a.withdrawnAt == null ? 'active' : 'withdrawn', withdrawnAt: a.withdrawnAt,
    })),
    withdrawalAndAmendment: amendment ? {
      amendmentId: amendment.id, status: amendment.status, issuedAt: amendment.issuedAt, receivedAt: amendment.receivedAt,
      changes: amendment.changes, originalReceiptHash: amendment.originalReceiptHash,
      addendum: amendment,
    } : null,
    physicalBasis: {
      contractualSetup: { slot: 'joint', requiredBaseplate: 'relative-ab', neededAngles: ['A:left', 'B:right'], latestAt: S.slots.find((s) => s.id === 'joint')?.latestAt },
      fixtureOccupation: segment ? {
        occupationId: segment.id, interval: [segment.startAt, segment.endAt], startKind: segment.startKind, releaseMode: segment.releaseMode,
        facts: 't=22 actual-fixture-in-use(joint,T) → t=26 matched-angle-proof(camera,joint,T) → t=27 actual-joint-pickup(K,joint) → t=27 actual-fixture-release(joint,T)',
      } : null,
      mountFacts: S.mounts.filter((m) => m.scene === 'take-26' || m.mountId === 'take-26-scene'),
      factStreamSeparation: '夹具 T 占用与底板 relative-ab 装夹/相对量取是不同事实来源；领取证据块把两者交叉引用到 take-26。',
    },
    integrity: integrity(run),
    deviceStreamCrossCheck: deviceCrossCheck(run),
  };
}

function credentialDossier(run, queryId) {
  const S = run.state;
  const auth = S.auths.find((a) => a.id === queryId);
  if (!auth) return null;
  const receipts = S.receipts.filter((r) => r.credentialRefs.includes(queryId));
  const amendments = S.amendments.filter((a) => a.basis?.credential === queryId || a.changes?.some((c) => c.credential === queryId));
  return {
    query: queryId,
    found: true,
    kind: 'authorization-record',
    title: `授权凭据 ${queryId}（${auth.owner} → ${auth.grantee} · ${auth.purpose}）`,
    branchId: run.branchId,
    answer: `授权 ${queryId} 于 t=${auth.at} 登记，范围 ${auth.segment ?? auth.scope}；`
      + (auth.withdrawnAt != null ? `已于 t=${auth.withdrawnAt} 撤回，撤回仅影响本授权。` : '至本分支终局仍有效。')
      + ` 引用它的回执：${receipts.map((r) => `${r.id}@t${r.at}`).join('、') || '无'}；相关补注：${amendments.map((a) => a.id).join('、') || '无'}。`,
    authorization: auth,
    receipts: receipts.map((r) => ({ id: r.id, recipient: r.recipient, at: r.at, scope: r.scope, status: r.status })),
    amendments,
    integrity: integrity(run),
  };
}

function receiptDossier(run, queryId) {
  const receipt = run.state.receipts.find((r) => r.id === queryId);
  if (!receipt) return null;
  const capture = captureForReceipt(run, receipt);
  const amendments = run.state.amendments.filter((a) => a.originalReceiptId === receipt.id);
  return {
    query: queryId,
    found: true,
    kind: 'receipt-evidence',
    title: `领取回执 ${receipt.id}（${receipt.recipient} · t=${receipt.at}）`,
    branchId: run.branchId,
    delivery: { ...receipt, raw: undefined },
    authorizationAtDelivery: receipt.authSnapshot,
    capture: capture ? { takeId: capture.takeId, plateId: capture.plateId, frames: frameMetas(capture), relativeMeasurement: capture.relativeMeasurement } : null,
    amendments,
    integrity: integrity(run),
  };
}

function amendmentDossier(run, queryId) {
  const amendment = run.state.amendments.find((a) => a.id === queryId);
  if (!amendment) return null;
  return {
    query: queryId, found: true, kind: 'amendment-addendum', title: `补注/改交记录 ${queryId}`,
    branchId: run.branchId, amendment, integrity: integrity(run),
  };
}

function orderDossier(run, queryId) {
  const decision = run.state.scheduleDecisions.find((d) => d.order === queryId);
  const segments = run.state.fixture.segments.filter((s) => s.occupant === queryId);
  const request = run.state.requests.find((r) => r.order === queryId);
  if (!decision && !segments.length) return null;
  return {
    query: queryId, found: true, kind: 'shoot-order-entry', title: `新拍摄单 ${queryId} 的夹具进场门`,
    branchId: run.branchId, request, scheduleDecision: decision, fixtureSegments: segments, integrity: integrity(run),
  };
}

export function buildEvidence(run, queryId) {
  // 设备层旧预览（inputs.json 的 release/deliveries）
  if (run.deviceAudit && ['pre-a', 'a1', 'buyer-A'].includes(queryId)) {
    return buildDevicePreviewDossier(run.deviceAudit, queryId);
  }
  if (queryId === 'B-s-21' || queryId === 'F-26-solo' || queryId === 'F-35-solo') {
    if (queryId === 'B-s-21') return independentPreviewDossier(run, queryId);
    const byReceipt = receiptDossier(run, queryId);
    if (byReceipt) return byReceipt;
    return independentPreviewDossier(run, 'B-s-21');
  }
  if (queryId === 'take-26' || queryId === 'K-27-joint') return jointTakeDossier(run, queryId);
  if (queryId === 'K-27-partial' || queryId === 'K-17-old-joint') {
    return receiptDossier(run, queryId) ?? { found: false, query: queryId };
  }
  if (queryId === 'A-j-21' || queryId === 'B-j-22') {
    return credentialDossier(run, queryId) ?? { found: false, query: queryId };
  }
  if (queryId?.startsWith('AM-')) return amendmentDossier(run, queryId) ?? { found: false, query: queryId };
  if (queryId === 'P') return orderDossier(run, 'P') ?? { found: false, query: 'P' };

  return {
    found: false,
    query: queryId,
    available: QUERYABLE_IDS,
    branchId: run.branchId,
    hint: '可查回的 id 见 available；也可用 node tools/evidence.mjs <id> --branch 1|2',
  };
}

/** 列出本次运行可查回的全部证据对象。 */
export function listEvidenceIds(run) {
  const ids = new Set();
  for (const r of run.state.receipts) { ids.add(r.id); for (const c of r.credentialRefs) ids.add(c); }
  for (const c of run.state.captures) { ids.add(c.takeId); }
  for (const a of run.state.amendments) ids.add(a.id);
  for (const d of run.state.scheduleDecisions) ids.add(d.order);
  if (run.deviceAudit) for (const p of run.deviceAudit.deliveredPreviews) ids.add(p.package), ids.add(p.releaseId);
  return [...ids];
}
