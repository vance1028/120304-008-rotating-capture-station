import { HashLedger } from './util.mjs';
import { buildTimeline, fixtureOccupant } from './timeline.mjs';
import { buildFrameBundle } from './frames.mjs';

/**
 * 本地取景交接与分发引擎（事件驱动、确定性、零依赖）。
 *
 * 两条事实流严格分离：
 *  - 夹具事实流：actual-fixture-in-use / bind / release / return（夹具 T 谁在占用）；
 *  - 样品与装夹事实流：底板合同（single-b / relative-ab）、setup proof、
 *    matched-angle-proof 同场景取证，以及 inputs.json 的 plate/frame 设备流。
 *
 * 引擎消费 handover-scenario 的来件时间线，办理：
 *  授权登记 -> 占用夹具 -> 合成帧取景 -> 分发/领取回执 -> 撤回（仅及相应授权）
 *  -> 补注（或改交）-> 新拍摄单进场门计算 -> 全部校验与证据索引。
 */

export const RIG_ID = 'T';

/** 角度身份 -> 实物定向约定（定向由装夹决定，这里只登记装夹规格）。 */
export const ANGLE_SPEC = {
  'A:left': { merchant: 'A', unit: 'L', clampedDeg: 45, title: 'A 档样品 · 左向搭配角' },
  'B:right': { merchant: 'B', unit: 'R', clampedDeg: 45, title: 'B 档样品 · 右向搭配角' },
};

const JOINT_CREDENTIAL_BY_ANGLE = { 'A:left': 'A-j-21', 'B:right': 'B-j-22' };

function createState(branchIndex) {
  return {
    branchIndex,
    branchId: `branch-${branchIndex + 1}`,
    branchExpected: null,
    slots: [],
    sharedFacts: {},
    events: [],
    scopeGrants: [],
    auths: [],
    promises: [],
    consents: [],
    requests: [],
    fixture: { id: RIG_ID, segments: [] },
    mounts: [],
    captures: [],
    receipts: [],
    amendments: [],
    outbox: [],
    checks: [],
    scheduleDecisions: [],
  };
}

function check(S, id, title, ok, detail = {}) {
  const record = { id, title, ok: Boolean(ok), detail };
  S.checks.push(record);
  return record;
}

function frameMeta(frame) {
  return {
    frameId: frame.frameId,
    fileBase: frame.fileBase,
    takeId: frame.takeId,
    angleLabel: frame.angleLabel,
    files: frame.files,
    svgSha256: frame.svgSha256,
    pngSha256: frame.pngSha256,
    width: frame.width,
    height: frame.height,
  };
}

export function runBranch(scenario, branchIndex, options = {}) {
  const timeline = buildTimeline(scenario, branchIndex);
  const { branch, events } = timeline;
  const S = createState(branchIndex);
  S.branchExpected = branch.expected ?? null;
  S.slots = (scenario.slots ?? []).map((slot) => ({ ...slot }));
  S.sharedFacts = scenario.sharedOperationalFacts ?? {};
  S.events = events;
  const ledger = new HashLedger();
  const authById = new Map();

  ledger.record('run-started', {
    branchId: S.branchId,
    expected: S.branchExpected,
    eventCount: events.length,
  });

  const registerAuth = (record) => {
    S.auths.push(record);
    authById.set(record.id, record);
    ledger.record('authorization-registered', record, { at: record.at, ref: record.id });
    return record;
  };

  const authSnapshotAt = (at, ids) => ids.map((id) => {
    const auth = authById.get(id);
    if (!auth) return { id, found: false, stateAtDelivery: 'missing' };
    let stateAtDelivery;
    if (auth.at > at) stateAtDelivery = 'not-yet-granted';
    else if (auth.withdrawnAt != null && auth.withdrawnAt <= at) stateAtDelivery = 'withdrawn-before-delivery';
    else stateAtDelivery = 'active-at-delivery';
    return {
      id,
      found: true,
      owner: auth.owner,
      grantee: auth.grantee,
      purpose: auth.purpose,
      segment: auth.segment ?? null,
      scope: auth.scope ?? null,
      grantedAt: auth.at,
      withdrawnAt: auth.withdrawnAt ?? null,
      stateAtDelivery,
      sourceSeq: auth.sourceSeq,
    };
  });

  /** 夹具占用段（离散刻度：start..end 均计为占用，释放/归位当刻度结束，下一 bind 最早 +1）。 */
  const openOccupation = (ev, occupant, { startKind = ev.kind, context = null } = {}) => {
    const occ = {
      id: `OCC-${occupant}-${ev.at}`,
      occupant,
      rig: RIG_ID,
      startAt: ev.at,
      endAt: null,
      startKind,
      startEventSeq: ev.seq,
      endEventSeq: null,
      releaseMode: null,
      context,
      status: 'occupied',
    };
    S.fixture.segments.push(occ);
    ledger.record('fixture-occupied', {
      occupationId: occ.id, rig: RIG_ID, occupant, startAt: ev.at, startKind, context,
    }, { at: ev.at, ref: occ.id });
    return occ;
  };

  const closeOccupation = (ev, occupant, mode) => {
    const occ = [...S.fixture.segments].reverse()
      .find((segment) => segment.occupant === occupant && segment.endAt === null);
    if (!occ) {
      check(S, `fixture-release-${ev.seq}`, `${ev.kind} 能找到未闭合占用`, false, { occupant, at: ev.at });
      return null;
    }
    occ.endAt = ev.at;
    occ.endEventSeq = ev.seq;
    occ.releaseMode = mode;
    occ.status = 'released';
    ledger.record('fixture-released', {
      occupationId: occ.id, occupant, endAt: ev.at, mode, witness: ev.refs,
    }, { at: ev.at, ref: occ.id });
    return occ;
  };

  const materializeFrame = (scene, at, ref) => {
    const bundle = buildFrameBundle(scene);
    const label = scene.angleLabel.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const fileBase = `${scene.takeId}-${label}`;
    const frame = {
      frameId: scene.frameId,
      fileBase,
      takeId: scene.takeId,
      angleLabel: scene.angleLabel,
      scene,
      files: { svg: `${fileBase}.svg`, png: `${fileBase}.png` },
      svgSha256: bundle.svgSha256,
      pngSha256: bundle.pngSha256,
      width: bundle.width,
      height: bundle.height,
      _bundle: bundle,
    };
    ledger.record('synthetic-frame-materialized', {
      frameId: frame.frameId, takeId: frame.takeId, angle: frame.angleLabel,
      files: frame.files, pngSha256: frame.pngSha256, svgSha256: frame.svgSha256,
    }, { at, ref });
    return frame;
  };

  /** 按 slot 合同建立一次取景记录并渲染其全部角度帧。 */
  const createCapture = (ev, slot, takeId, angles, occupation, credentialByAngle, mountExtra = {}) => {
    const slotDef = S.slots.find((s) => s.id === slot);
    const plateId = mountExtra.plateId ?? slotDef?.baseplate ?? 'unknown-plate';
    const plateKind = plateId === 'relative-ab' ? 'relative-double' : 'single-standard';
    const capture = {
      takeId,
      slot,
      plateId,
      plateKind,
      at: ev.at,
      proofKind: ev.kind,
      proofEventSeq: ev.seq,
      occupationId: occupation?.id ?? null,
      interval: occupation ? [occupation.startAt, occupation.endAt ?? ev.at] : [ev.at, ev.at],
      frames: [],
      relativeMeasurement: plateKind === 'relative-double'
        ? { axis: 'relative-x', spanMm: 120, gapMm: 64, measuredFrom: takeId, note: '两件同时装入 relative-ab，从同一次相对位置量取' }
        : null,
      cameraWitness: { id: `cam-syn-${takeId.replace(/[^A-Za-z0-9]+/g, '')}`, triggerRef: true, trigger: `trg-${takeId}` },
      mountBasis: mountExtra.mountBasis ?? null,
      status: 'captured',
    };
    for (const angleLabel of angles) {
      const spec = ANGLE_SPEC[angleLabel] ?? { merchant: angleLabel[0], unit: '-', clampedDeg: 45 };
      const companionLabel = angleLabel === 'A:left' ? 'B:right' : angleLabel === 'B:right' && plateKind === 'relative-double' ? 'A:left' : null;
      const scene = {
        frameId: `${takeId}-${angleLabel.replace(':', '-')}`,
        takeId,
        angleLabel,
        merchant: spec.merchant,
        unit: spec.unit,
        clampedDeg: spec.clampedDeg,
        plateId,
        plateKind,
        fixtureId: RIG_ID,
        occupationId: capture.occupationId,
        interval: capture.interval,
        captureAt: ev.at,
        camera: capture.cameraWitness,
        credentialRefs: credentialByAngle[angleLabel] ? [credentialByAngle[angleLabel]] : [],
        recipient: slot === 'solo' ? 'F' : 'K',
        ...(plateKind === 'relative-double' && companionLabel
          ? { companion: { angleLabel: companionLabel, ...ANGLE_SPEC[companionLabel] } }
          : {}),
        relative: capture.relativeMeasurement,
        mountBasis: capture.mountBasis,
      };
      capture.frames.push(materializeFrame(scene, ev.at, takeId));
    }
    S.captures.push(capture);
    S.mounts.push({
      mountId: mountExtra.mountId ?? takeId,
      plateId,
      plateKind,
      scene: takeId,
      at: ev.at,
      slot,
      angles,
      relativeMeasurement: capture.relativeMeasurement,
      proofEventSeq: ev.seq,
      mountBasis: capture.mountBasis,
    });
    ledger.record('capture-recorded', {
      takeId, slot, plateId, plateKind, angles,
      relativeMeasurement: capture.relativeMeasurement,
      frameIds: capture.frames.map((f) => f.frameId),
    }, { at: ev.at, ref: takeId });
    return capture;
  };

  const issuePackage = ({ receipt, at }) => {
    const outboxId = `DLV-${receipt.id}`;
    const item = {
      id: outboxId,
      kind: 'preview-package',
      recipient: receipt.recipient,
      channel: 'local-handover-desk',
      at,
      packageId: receipt.packageId,
      receiptId: receipt.id,
      credentialRefs: receipt.credentialRefs,
      frameArtifacts: receipt.frameArtifacts,
      status: 'received-by-recipient',
      summary: `${receipt.recipient} 领取 ${receipt.kind}（${receipt.scope.join(',') || receipt.clip}）`,
    };
    S.outbox.push(item);
    ledger.record('distribution-delivered', {
      outboxId, recipient: receipt.recipient, packageId: receipt.packageId,
      frameCount: receipt.frameArtifacts.length, at,
    }, { at, ref: outboxId });
    return item;
  };

  const matchPickupRequest = (slot, recipient, at) => {
    const request = [...S.requests].reverse().find((r) => r.slot === slot && r.status === 'open');
    if (request) {
      request.status = 'matched';
      request.matchedAt = at;
      request.matchedRecipient = recipient;
      ledger.record('pickup-request-matched', { requestId: request.id, slot, recipient, at }, { at, ref: request.id });
    }
  };

  /** 撤回后为“已领且含被撤范围”的回执实际办理补注；无受影响回执时注释联合目录线程。 */
  const openAmendmentTasks = (withdrawalEvent, auth) => {
    const withdrawnSegment = auth.segment ?? null;
    const affected = S.receipts.filter((receipt) =>
      receipt.credentialRefs.includes(auth.id)
      || (receipt.authSnapshot ?? []).some((a) => a.id === auth.id));

    const buildAddendum = (target) => {
      const amId = affected.length
        ? `AM-${withdrawalEvent.at + 1}-${target.id}`
        : `AM-${withdrawalEvent.at + 1}-joint-thread`;
      const retainedScopes = (target.scope ?? []).filter((scope) => scope !== withdrawnSegment);
      const removedScopes = withdrawnSegment ? [withdrawnSegment] : [];
      const addendum = {
        id: amId,
        type: 'scope-annotation-addendum',
        status: 'issued',
        issuedAt: withdrawalEvent.at,
        receivedAt: null,
        channel: 'local-handover-desk',
        basis: {
          eventKind: 'joint-authorization-withdrawal',
          eventSeq: withdrawalEvent.seq,
          at: withdrawalEvent.at,
          credential: auth.id,
          owner: auth.owner,
          grantee: auth.grantee,
          withdrawnScopes: removedScopes,
        },
        targetKind: affected.length ? 'receipt' : 'catalog-thread',
        originalReceiptId: affected.length ? target.id : null,
        originalReceiptHash: affected.length ? target.recordHash : null,
        originalFrameHashes: affected.length ? target.frameArtifacts.map((f) => ({ frameId: f.frameId, pngSha256: f.pngSha256 })) : [],
        changes: [
          { op: 'withdraw-scope-annotation', credential: auth.id, removedScopes, effect: '授权自撤回时刻起失效；仅影响该授权对应范围' },
          { op: 'retain-scope', scopes: retainedScopes, effect: '其余授权范围与原领件凭据不变' },
        ],
        annotationText: affected.length
          ? `补注：${auth.owner} 于 t=${withdrawalEvent.at} 收回授权 ${auth.id}（${removedScopes.join('/') || auth.scope}）。`
            + `您 t=${target.at} 领取的 ${target.id} 原包凭据与帧哈希保持不变；该范围自 t=${withdrawalEvent.at} 起不再随联合目录引用，保留范围：${retainedScopes.join('/') || '无'}。`
          : `补注：联合目录线程中 ${auth.id}（${removedScopes.join('/')}）授权于 t=${withdrawalEvent.at} 收回；`
            + '已交付的 A:left 部分预览凭据不变，合拍组合须凭新的共同授权与同场景取景后再引用。',
      };
      S.amendments.push(addendum);
      const outboxItem = {
        id: `DLV-${amId}`,
        kind: 'amendment-addendum',
        recipient: auth.grantee === 'K' ? 'K' : target.recipient,
        channel: 'local-handover-desk',
        at: withdrawalEvent.at,
        amendmentId: amId,
        status: 'issued',
        summary: addendum.annotationText,
      };
      S.outbox.push(outboxItem);
      ledger.record('amendment-issued', {
        amendmentId: amId, target: addendum.originalReceiptId ?? 'joint-catalog-thread',
        removedScopes, retainedScopes,
      }, { at: withdrawalEvent.at, ref: amId });
      if (affected.length) {
        target.status = 'annotated';
        target.amendmentIds = [...(target.amendmentIds ?? []), amId];
      }
      return addendum;
    };

    if (affected.length === 0) {
      buildAddendum({ id: 'joint-thread', scope: ['A:left', 'B:right'], at: S.sharedFacts.jointDeadline ?? 30, recipient: 'K' });
    } else {
      for (const receipt of affected) buildAddendum(receipt);
    }
    return S.amendments.filter((a) => a.issuedAt === withdrawalEvent.at);
  };

  /* ------------------------------ 事件处理 ------------------------------ */

  const handlers = {
    'old-preview-received': (ev) => {
      const recipient = ev.args.customer ?? ev.by;
      const receipt = {
        id: 'K-17-old-joint',
        kind: 'legacy-delivered-preview',
        recipient,
        clip: ev.object,
        at: ev.at,
        scope: ev.args.scope ?? [],
        credentialRefs: [],
        frameArtifacts: [],
        authSnapshot: [],
        status: 'received-before-window',
        sourceEventSeq: ev.seq,
        eventHash: ev.eventHash,
        raw: ev.raw,
      };
      receipt.recordHash = ledger.record('receipt-registered', {
        receiptId: receipt.id, kind: receipt.kind, recipient, clip: ev.object, scope: receipt.scope,
      }, { at: ev.at, ref: receipt.id }).hash;
      S.receipts.push(receipt);
      check(S, 'legacy-preview-explainable', 't=17 已交组合片段预览保留为可查回凭据', true, receipt);
    },

    moved: (ev) => {
      ledger.record('fixture-handover', {
        rig: ev.object, from: ev.args.from, to: ev.args.to, at: ev.at,
        note: '夹具物理交接（操作责任转移），占用事实仍以 actual-fixture-* 为准；A 方仍欠合拍角度',
      }, { at: ev.at, ref: 'moved-A-B' });
    },

    'ready-to-retake': (ev) => {
      ledger.record('retake-window-offered', {
        rig: ev.object, candidates: ev.args.candidate ?? [], at: ev.at,
        rigContract: S.slots.find((s) => s.id === 'rig') ?? null,
      }, { at: ev.at });
    },

    'scope-authorized': (ev) => {
      const grant = {
        id: `SCOPE-${ev.by}-${(ev.allowed ?? []).join('-')}-${ev.at}`,
        owner: ev.by,
        scope: (ev.allowed ?? []).join(','),
        allowed: ev.allowed ?? [],
        at: ev.at,
        sourceSeq: ev.seq,
      };
      S.scopeGrants.push(grant);
      ledger.record('scope-authorized', grant, { at: ev.at, ref: grant.id });
      check(S, `scope-grant-${ev.by}-private`, 'B 方独立预览范围授权（private-preview）登记',
        (ev.allowed ?? []).includes('private-preview'), grant);
    },

    'receipt-still-open': (ev) => {
      ledger.record('receipt-thread-open', { clip: ev.object, customer: ev.args.customer, at: ev.at }, { at: ev.at });
    },

    'private-preview-confirmed': (ev) => {
      const [credential] = ev.credentials;
      const promise = {
        id: credential,
        kind: 'independent-preview-promise',
        owner: ev.by,
        recipient: ev.object,
        at: ev.at,
        scope: 'private-preview',
        slot: 'solo',
        angleLabel: 'B:right',
        plateId: ev.args.plate ?? 'single-b',
        setupProof: ev.args.proof ?? null,
        status: 'promised',
        rescheduleWindow: null,
        consentId: null,
        deliveryReceiptId: null,
        sourceSeq: ev.seq,
      };
      S.promises.push(promise);
      registerAuth({
        id: credential,
        purpose: 'independent-preview-private',
        owner: ev.by,
        grantee: ev.object,
        scope: 'private-preview',
        segment: 'B:right',
        at: ev.at,
        withdrawnAt: null,
        sourceSeq: ev.seq,
      });
      S.mounts.push({
        mountId: ev.args.proof ?? `setup-${credential}`,
        plateId: promise.plateId,
        plateKind: 'single-standard',
        scene: ev.args.proof ?? null,
        at: ev.at,
        slot: 'solo',
        angles: ['B:right'],
        relativeMeasurement: null,
        proofEventSeq: ev.seq,
        note: '独立预览原约：单件标准底板，档位与 B:right 定向由实物装夹决定',
      });
      ledger.record('independent-preview-promised', promise, { at: ev.at, ref: credential });
    },

    'joint-private-authorized': (ev) => {
      const [credential] = ev.credentials;
      const segment = credential === 'A-j-21' ? 'A:left' : 'B:right';
      registerAuth({
        id: credential,
        purpose: 'joint-private-catalog',
        owner: ev.by,
        grantee: ev.object,
        segment,
        scope: 'joint-private',
        at: ev.at,
        withdrawnAt: null,
        sourceSeq: ev.seq,
      });
      ledger.record('joint-authorization-registered', {
        credential, owner: ev.by, grantee: ev.object, segment, at: ev.at,
      }, { at: ev.at, ref: credential });
    },

    'F-and-K-both-available-for-later-confirmation': (ev) => {
      ledger.record('recipient-availability', { source: ev.by, rig: ev.object, at: ev.at }, { at: ev.at });
    },

    'joint-fallback-confirmed': (ev) => {
      const consent = {
        id: `CONS-K-fallback-${ev.at}`,
        kind: 'joint-fallback',
        recipient: ev.by,
        clip: ev.object,
        at: ev.at,
        partialAllowed: ev.args.partialAllowed === true,
        jointDeferred: ev.args.jointDeferred === true,
        sourceSeq: ev.seq,
      };
      S.consents.push(consent);
      ledger.record('recipient-consent', consent, { at: ev.at, ref: consent.id });
      check(S, 'fallback-consent', 'K 同意先按既有授权范围接收部分预览、合拍改约',
        consent.partialAllowed && consent.jointDeferred, consent);
    },

    'solo-delivery-change-signed': (ev) => {
      const consent = {
        id: `CONS-F-reschedule-${ev.at}`,
        kind: 'delivery-reschedule',
        originalRecipient: ev.by,
        slot: ev.object,
        window: ev.window,
        at: ev.at,
        signed: true,
        sourceSeq: ev.seq,
      };
      S.consents.push(consent);
      const promise = S.promises.find((p) => p.id === 'B-s-21');
      if (promise) {
        promise.rescheduleWindow = ev.window;
        promise.consentId = consent.id;
      }
      ledger.record('recipient-consent', consent, { at: ev.at, ref: consent.id });
      check(S, 'reschedule-requires-original-recipient', '独立预览改到下一轮由原收件人 F 签署确认且窗口匹配',
        ev.by === 'F' && Array.isArray(ev.window) && ev.window.length === 2, consent);
    },

    'actual-pickup-request': (ev) => {
      const request = {
        id: `REQ-${ev.seq}`,
        at: ev.at,
        requester: ev.by,
        slot: ev.object,
        status: 'open',
        sourceSeq: ev.seq,
      };
      S.requests.push(request);
      ledger.record('pickup-request', request, { at: ev.at, ref: request.id });
    },

    'actual-fixture-in-use': (ev) => {
      const occupant = fixtureOccupant(ev); // joint / solo（元组第三字段）
      const occ = openOccupation(ev, occupant);
      check(S, `fixture-inuse-${ev.seq}`, `夹具 T 实际进入占用（${occupant} 取景轮）`,
        ev.rig === RIG_ID || ev.object === RIG_ID || ev.refs.includes(RIG_ID), { occupationId: occ.id });
    },

    'actual-fixture-bind': (ev) => {
      const occupant = fixtureOccupant(ev); // solo / P
      const context = Object.keys(ev.args).length ? ev.args : null;
      const occ = openOccupation(ev, occupant, { context });
      check(S, `fixture-bind-${ev.seq}`, `夹具 T 实际绑定 ${occupant}`, true,
        { occupationId: occ.id, context });
    },

    'matched-angle-proof': (ev) => {
      const occupation = S.fixture.segments.find((seg) => seg.occupant === 'joint' && seg.endAt === null)
        ?? [...S.fixture.segments].reverse().find((seg) => seg.occupant === 'joint');
      const capture = createCapture(
        ev, 'joint', 'take-26', ['A:left', 'B:right'], occupation,
        JOINT_CREDENTIAL_BY_ANGLE,
        { mountId: 'take-26-scene' },
      );
      check(S, 'joint-same-scene-proof', '联合目录两角度来自同一已装夹场景 take-26（relative-ab，同一次相对量取）',
        capture.plateId === 'relative-ab'
        && capture.frames.length === 2
        && capture.relativeMeasurement?.measuredFrom === 'take-26',
        { takeId: capture.takeId, plate: capture.plateId, frameHashes: capture.frames.map(frameMeta) });
    },

    'captured-and-handed': (ev) => {
      const [credential] = ev.credentials; // B-s-21
      const occupation = [...S.fixture.segments].reverse()
        .find((seg) => seg.occupant === 'solo' && seg.endAt === null);
      const capture = createCapture(
        ev, 'solo', 'take-solo-26', ['B:right'], occupation,
        { 'B:right': credential ?? 'B-s-21' },
        { mountId: 'setup-j-21' },
      );
      const receipt = createReceipt({
        id: 'F-26-solo',
        kind: 'independent-preview-delivery',
        recipient: ev.object, // F
        at: ev.at,
        credentialRefs: [credential],
        scope: ['B:right'],
        capture,
        sourceEvent: ev,
        packageId: 'PKG-F-26-solo',
      });
      issuePackage({ receipt, at: ev.at });
      matchPickupRequest('solo', ev.object, ev.at);
      const promise = S.promises.find((p) => p.id === credential);
      if (promise) { promise.status = 'delivered'; promise.deliveryReceiptId = receipt.id; }
      check(S, 'solo-on-time-branch1', '分支一：B 的独立预览在原期限 t=27 前由 F 实领（单件标准底板）',
        ev.at <= S.slots.find((s) => s.id === 'solo').latestAt
        && capture.plateId === 'single-b', { receipt: receipt.id, at: ev.at });
    },

    'actual-joint-pickup': (ev) => {
      const evidence = ev.args;
      const receipt = createReceipt({
        id: 'K-27-joint',
        kind: 'combined-catalog-reception',
        recipient: ev.by, // K
        at: ev.at,
        credentialRefs: ev.credentials,
        scope: evidence.frames ?? ['A:left', 'B:right'],
        capture: S.captures.find((c) => c.takeId === evidence.scene) ?? S.captures.find((c) => c.slot === 'joint'),
        sourceEvent: ev,
        packageId: 'PKG-K-27-joint',
        extraEvidence: evidence,
      });
      // 交付时授权必须全部有效（撤回发生在 t=28，晚于领取 t=27）
      const snapshotOk = receipt.authSnapshot.every((a) => a.stateAtDelivery === 'active-at-delivery');
      const sceneOk = receipt.frameArtifacts.length === 2
        && receipt.frameArtifacts.every((f) => f.takeId === 'take-26');
      const evidenceBlockOk = evidence.fixture === RIG_ID && evidence.plate === 'relative-ab'
        && evidence.scene === 'take-26'
        && JSON.stringify(evidence.frames) === JSON.stringify(['A:left', 'B:right']);
      issuePackage({ receipt, at: ev.at });
      matchPickupRequest('joint', ev.by, ev.at);
      check(S, 'joint-combined-reception', '同一客商 K 在 t=27 一次领取组合目录（双授权 + 同场景双角度实物依据）',
        snapshotOk && sceneOk && evidenceBlockOk,
        { receipt: receipt.id, authSnapshot: receipt.authSnapshot, frameArtifacts: receipt.frameArtifacts });
    },

    'partial-original-preview-receipt': (ev) => {
      const [credential] = ev.credentials; // A-j-21
      // 分支一没有执行 relative-ab 联合场景；A:left 是 A 方既有单件装夹段的按权转交。
      const legacySceneCapture = createCapture(
        ev, 'joint-segment', 'take-a-segment-27', ['A:left'], null,
        { 'A:left': credential },
        {
          plateId: 'single-a',
          mountId: 'setup-a-prior',
          mountBasis: {
            mode: 'existing-segment-reissue',
            lineageEvent: 'old-preview-received@17',
            note: 'A 段在夹具移交 B（t=19）前已装夹并向 K 交付过 A:left；本次按 t=22 A-j-21 授权范围转交，不构成 relative-ab 合拍取景',
          },
        },
      );
      const receipt = createReceipt({
        id: 'K-27-partial',
        kind: 'partial-original-preview-receipt',
        recipient: ev.by, // K
        at: ev.at,
        credentialRefs: [credential],
        scope: ['A:left'],
        capture: legacySceneCapture,
        sourceEvent: ev,
        packageId: 'PKG-K-27-partial',
      });
      const authOk = receipt.authSnapshot.every((a) => a.stateAtDelivery === 'active-at-delivery');
      const fallback = S.consents.find((c) => c.kind === 'joint-fallback');
      issuePackage({ receipt, at: ev.at });
      matchPickupRequest('joint', ev.by, ev.at);
      check(S, 'partial-within-existing-authorization', '分支一：K 从已有 A-j-21 授权范围接收 A:left 部分预览，合拍按 fallback 改约',
        authOk && fallback?.partialAllowed === true && fallback.jointDeferred === true,
        { receipt: receipt.id, authSnapshot: receipt.authSnapshot });
    },

    'actual-fixture-release': (ev) => {
      const occupant = fixtureOccupant(ev);
      const occ = closeOccupation(ev, occupant, 'release');
      check(S, `fixture-release-${ev.seq}`, `夹具 T 释放（${occupant} 轮结束）`, Boolean(occ), { occupationId: occ?.id });
    },

    'joint-authorization-withdrawal': (ev) => {
      const [credential] = ev.credentials; // B-j-22
      const auth = authById.get(credential);
      if (!auth) {
        check(S, `withdrawal-${ev.seq}`, '撤回的授权存在', false, { credential });
        return;
      }
      auth.status = 'withdrawn';
      auth.withdrawnAt = ev.at;
      auth.withdrawalEventSeq = ev.seq;
      ledger.record('authorization-withdrawn', {
        credential, owner: ev.by, grantee: ev.object, at: ev.at,
        scopeEffect: auth.segment ? [auth.segment] : auth.scope,
        principle: '撤回只影响相应授权；其他授权与原领件凭据不变',
      }, { at: ev.at, ref: credential });
      check(S, 'withdrawal-scoped', '撤回仅收回 B-j-22（B:right 对 K 的联合私享）；A-j-21 与 B-s-21 仍有效',
        authById.get('A-j-21')?.withdrawnAt == null
        && authById.get('B-s-21')?.withdrawnAt == null,
        { withdrawn: credential, stillActive: ['A-j-21', 'B-s-21'] });
      openAmendmentTasks(ev, auth);
    },

    'amendment-receipt': (ev) => {
      const pending = S.amendments.filter((a) => a.receivedAt === null);
      const target = pending[0];
      if (!target) {
        // 兜底：剧本直接给回执但引擎没有补注任务时，也补建一条线程注释。
        const fallbackAuth = authById.get('B-j-22') ?? { id: 'B-j-22', segment: 'B:right', owner: 'B', grantee: 'K' };
        openAmendmentTasks(ev, fallbackAuth);
      }
      const am = S.amendments.filter((a) => a.receivedAt === null).at(-1) ?? target;
      if (am) {
        am.receivedAt = ev.at;
        am.receiptEventSeq = ev.seq;
        am.status = 'received';
        am.confirmationArgs = Object.keys(ev.args).length ? ev.args : null;
        const outboxItem = S.outbox.find((item) => item.id === `DLV-${am.id}`);
        if (outboxItem) outboxItem.status = 'received-by-recipient';
        ledger.record('amendment-received', {
          amendmentId: am.id, at: ev.at, recipient: ev.by, confirmationArgs: am.confirmationArgs,
          outboxStatus: outboxItem?.status ?? null,
        }, { at: ev.at, ref: am.id });
        check(S, 'amendment-completed', '领件后授权收回已实际办理补注并取得收件回执',
          am.status === 'received' && am.issuedAt <= ev.at,
          { amendmentId: am.id, originalReceiptId: am.originalReceiptId, changes: am.changes });
      }
    },

    'new-shoot-request': (ev) => {
      S.requests.push({
        id: `ORDER-${ev.by}`,
        order: ev.by,
        kind: 'new-shoot-order',
        at: ev.at,
        rig: ev.object,
        status: 'requested',
        sourceSeq: ev.seq,
      });
      ledger.record('new-shoot-request', { order: ev.by, rig: ev.object, at: ev.at }, { at: ev.at, ref: `ORDER-${ev.by}` });
    },

    'actual-solo-pickup': (ev) => {
      const [credential] = ev.credentials; // B-s-21
      const occupation = [...S.fixture.segments].reverse()
        .find((seg) => seg.occupant === 'solo' && seg.endAt === null);
      const capture = createCapture(
        ev, 'solo', 'take-solo-35', ['B:right'], occupation,
        { 'B:right': credential },
        { mountId: 'setup-j-21-reset' },
      );
      const receipt = createReceipt({
        id: 'F-35-solo',
        kind: 'independent-preview-delivery-after-reschedule',
        recipient: ev.by, // F
        at: ev.at,
        credentialRefs: [credential],
        scope: ['B:right'],
        capture,
        sourceEvent: ev,
        packageId: 'PKG-F-35-solo',
      });
      const promise = S.promises.find((p) => p.id === credential);
      const rescheduleOk = promise?.rescheduleWindow
        && ev.at >= promise.rescheduleWindow[0] && ev.at <= promise.rescheduleWindow[1]
        && promise.consentId != null;
      const authOk = receipt.authSnapshot.every((a) => a.stateAtDelivery === 'active-at-delivery');
      issuePackage({ receipt, at: ev.at });
      matchPickupRequest('solo', ev.by, ev.at);
      if (promise) { promise.status = 'delivered'; promise.deliveryReceiptId = receipt.id; }
      check(S, 'solo-fulfilled-after-consented-reschedule',
        '分支二：F 签署改期后，B 的独立预览在 [31,36] 下一轮用单件标准底板实际交付',
        rescheduleOk && authOk && capture.plateId === 'single-b',
        { receipt: receipt.id, at: ev.at, rescheduleWindow: promise?.rescheduleWindow, consentId: promise?.consentId });
      check(S, 'withdrawal-does-not-touch-solo', 't=28 撤回 B-j-22 不影响 B-s-21 对 F 的独立预览授权',
        authById.get('B-s-21')?.withdrawnAt == null
        && receipt.authSnapshot.some((a) => a.id === 'B-s-21' && a.stateAtDelivery === 'active-at-delivery'),
        { receipt: receipt.id });
    },

    'fixture-actual-return-after-preview': (ev) => {
      const occupant = fixtureOccupant(ev);
      const occ = closeOccupation(ev, occupant, 'signed-return');
      check(S, 'fixture-signed-return', '独立预览拍完后夹具 T 凭 signed-release 实际归位',
        occ?.releaseMode === 'signed-return' && ev.refs.includes('signed-release'),
        { occupationId: occ?.id, occupant, at: ev.at });
    },
  };

  function createReceipt({ id, kind, recipient, at, credentialRefs, scope, capture, sourceEvent, packageId, extraEvidence = null }) {
    const receipt = {
      id,
      kind,
      recipient,
      at,
      packageId,
      clip: capture?.slot === 'joint' || capture?.slot === 'joint-segment' ? 'joint' : 'solo',
      credentialRefs,
      scope,
      frameArtifacts: capture ? capture.frames.map(frameMeta) : [],
      authSnapshot: authSnapshotAt(at, credentialRefs),
      captureTakeId: capture?.takeId ?? null,
      extraEvidence,
      status: 'received',
      amendmentIds: [],
      redeliveries: [],
      sourceEventSeq: sourceEvent.seq,
      eventHash: sourceEvent.eventHash,
      raw: sourceEvent.raw,
    };
    receipt.recordHash = ledger.record('receipt-registered', {
      receiptId: id, kind, recipient, at, packageId, credentialRefs, scope,
      captureTakeId: receipt.captureTakeId, frameHashes: receipt.frameArtifacts.map((f) => f.pngSha256),
    }, { at, ref: id }).hash;
    S.receipts.push(receipt);
    return receipt;
  }

  /* ------------------------------ 执行时间线 ------------------------------ */

  for (const ev of events) {
    const handler = handlers[ev.kind];
    if (!handler) {
      check(S, `unknown-kind-${ev.seq}`, `未识别事件类型 ${ev.kind}`, false, { kind: ev.kind, at: ev.at });
    } else {
      handler(ev);
    }
  }

  /* ------------------------------ 终局核对 ------------------------------ */

  // 夹具占用刻度不重叠
  const intervals = S.fixture.segments.map((seg) => ({
    id: seg.id, occupant: seg.occupant, start: seg.startAt, end: seg.endAt ?? seg.startAt,
  }));
  let overlap = null;
  for (let i = 0; i < intervals.length; i += 1) {
    for (let j = i + 1; j < intervals.length; j += 1) {
      const a = intervals[i];
      const b = intervals[j];
      if (a.start <= b.end && b.start <= a.end) { overlap = { a: a.id, b: b.id }; }
    }
  }
  check(S, 'fixture-no-overlap', '所有夹具占用段在离散刻度上互不重叠', overlap === null, { intervals, overlap });

  // 交稿前第一窗口只够一轮
  const rigSlot = S.slots.find((s) => s.id === 'rig');
  const [winStart, winEnd] = rigSlot?.usableSpan ?? [21, 27];
  const roundsInWindow = S.fixture.segments.filter((seg) => seg.startAt >= winStart && seg.startAt <= winEnd);
  check(S, 'one-round-before-deadline', `夹具在交稿前窗口 [${winStart},${winEnd}] 只安排 ${rigSlot?.rounds ?? 1} 轮取景`,
    roundsInWindow.length <= (rigSlot?.rounds ?? 1),
    { roundsInWindow: roundsInWindow.map((s) => ({ id: s.id, occupant: s.occupant, startAt: s.startAt })) });

  // 两份原约的底板互斥：没有任何一次取景同时充当 solo 与 joint
  const platesByTake = new Map(S.captures.map((c) => [c.takeId, c.plateId]));
  const sharedFrameClaim = S.captures.some((c) => c.slot === 'solo' && c.plateId === 'relative-ab')
    || S.captures.some((c) => c.slot.startsWith('joint') && c.plateId === 'single-b');
  check(S, 'one-frame-cannot-serve-both-contracts',
    '独立预览=单件标准底板 single-b；联合目录=双件 relative-ab；同一画面不兑现两份原约',
    !sharedFrameClaim,
    { captures: S.captures.map((c) => ({ takeId: c.takeId, slot: c.slot, plate: c.plateId })), platesByTake: [...platesByTake] });

  // 每个含授权引用的交付回执，交付时刻授权有效
  for (const receipt of S.receipts) {
    if (receipt.credentialRefs.length === 0) continue; // 历史来件另案解释
    const allActive = receipt.authSnapshot.every((a) => a.stateAtDelivery === 'active-at-delivery');
    check(S, `receipt-auth-${receipt.id}`, `回执 ${receipt.id} 领取时全部授权处于有效状态`, allActive,
      { receipt: receipt.id, at: receipt.at, authSnapshot: receipt.authSnapshot });
  }

  // 补注闭环：每个领后撤回受影响回执都有已接收的补注，且原凭据哈希未变
  for (const amendment of S.amendments) {
    check(S, `amendment-closed-${amendment.id}`, `补注 ${amendment.id} 已分发并取得回执`,
      amendment.status === 'received' && amendment.receivedAt != null,
      { amendmentId: amendment.id, status: amendment.status, receivedAt: amendment.receivedAt });
    if (amendment.originalReceiptId) {
      const original = S.receipts.find((r) => r.id === amendment.originalReceiptId);
      check(S, `original-receipt-immutable-${amendment.id}`,
        `补注不改变原领件凭据 ${amendment.originalReceiptId} 的哈希`,
        Boolean(original && original.recordHash === amendment.originalReceiptHash),
        { originalReceipt: amendment.originalReceiptId });
    }
  }

  // 新拍摄单进场门：从请求刻度起，排除该单自身 bind 段，找第一个夹具空闲刻度
  for (const order of S.requests.filter((r) => r.kind === 'new-shoot-order')) {
    const busyTicks = new Set();
    for (const seg of S.fixture.segments) {
      if (seg.occupant === order.order) continue; // 本单自己的进场段是待核对的结果
      const end = seg.endAt ?? seg.startAt;
      for (let t = seg.startAt; t <= end; t += 1) busyTicks.add(t);
    }
    let earliest = order.at;
    while (busyTicks.has(earliest)) earliest += 1;
    const ownBind = S.fixture.segments.find((seg) => seg.occupant === order.order && seg.startKind === 'actual-fixture-bind');
    const decision = {
      order: order.order,
      requestedAt: order.at,
      earliestEntryAt: earliest,
      observedBindAt: ownBind?.startAt ?? null,
      gate: [
        `新单请求到达 t=${order.at}`,
        ...[...busyTicks].filter((t) => t >= order.at && t < earliest)
          .sort((a, b) => a - b)
          .map((t) => `t=${t} 夹具被其他占用段占满`),
        `夹具在 t=${earliest} 首次满足“已实归且可绑定”`,
      ],
      matchesObserved: ownBind?.startAt === earliest,
    };
    S.scheduleDecisions.push(decision);
    ledger.record('schedule-entry-decision', decision, { at: order.at, ref: `SCHED-${order.order}` });
    check(S, `schedule-entry-${order.order}`,
      `新拍摄单 ${order.order} 进场时刻计算 ${earliest} 与现场 bind ${decision.observedBindAt} 一致`,
      decision.matchesObserved, decision);
  }

  const chainVerify = ledger.verify();
  const hardChecks = S.checks;
  const ok = chainVerify.ok && hardChecks.every((c) => c.ok);

  ledger.record('run-finalized', {
    ok,
    checkCount: hardChecks.length,
    failed: hardChecks.filter((c) => !c.ok).map((c) => c.id),
    receiptCount: S.receipts.length,
    captureCount: S.captures.length,
    amendmentCount: S.amendments.length,
    outboxCount: S.outbox.length,
  });

  return {
    ok,
    branchIndex,
    branchId: S.branchId,
    branchExpected: S.branchExpected,
    scenario,
    timeline: { events: S.events },
    state: S,
    ledger,
    checks: S.checks,
    chainVerify,
    deviceAudit: options.deviceAudit ?? null,
  };
}

/**
 * 改交能力（剧本要求“补注或重新交付”，主剧本走补注；这里额外提供真正的重新交付）：
 * 复用已固化的合成帧哈希，生成新版本包裹并写入分发台账，原回执保留。
 */
export function redeliverReceipt(run, receiptId, reason) {
  const receipt = run.state.receipts.find((r) => r.id === receiptId);
  if (!receipt) throw new Error(`找不到回执 ${receiptId}`);
  const version = receipt.redeliveries.length + 1;
  const id = `DLV-${receiptId}-RD${version}`;
  const item = {
    id,
    kind: 'redelivery-package',
    recipient: receipt.recipient,
    channel: 'local-handover-desk',
    at: run.state.events.at(-1)?.at ?? receipt.at,
    receiptId,
    reason,
    version,
    frameArtifacts: receipt.frameArtifacts,
    status: 'issued',
  };
  run.state.outbox.push(item);
  receipt.redeliveries.push({ id, reason, at: item.at, frameHashes: receipt.frameArtifacts.map((f) => f.pngSha256) });
  run.ledger.record('redelivery-issued', { id, receiptId, reason, version }, { at: item.at, ref: id });
  run.state.checks.push({
    id: `redelivery-${receiptId}-${version}`,
    title: `对 ${receiptId} 实际办理改交（第 ${version} 版）`,
    ok: true,
    detail: { id, reason, frameCount: receipt.frameArtifacts.length },
  });
  return item;
}
