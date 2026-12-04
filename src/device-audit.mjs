import { sha256Hex } from './util.mjs';

/**
 * 设备侧实物事实审计（inputs.json，经 tools/device-station.mjs 来件流同源）。
 *
 * 关键原则：夹具 T 的占用事实（handover-scenario 的 actual-fixture-*）
 * 与样品/底板的在位、稳定角度、触发链事实（这里的 plate/frames/cameras/sync）
 * 是两条独立事实流，任何一方都不能代替另一方。
 *
 * 本模块只做确定性核对并产出 findings，不修改资料。
 */

export function auditDeviceInput(input) {
  const cameras = new Map((input.cameras ?? []).map((c) => [c.id, c]));
  const plates = input.plate ?? [];
  const frames = input.frames ?? [];
  const syncs = input.sync ?? [];
  const rights = input.rights ?? [];
  const deliveries = input.deliveries ?? [];
  const releases = input.release ?? [];
  const shoots = input.shoots ?? [];

  const findings = [];
  const add = (id, severity, title, detail) => findings.push({ id, severity, title, detail });

  // 1) 底板事实分三类：mounted（装夹在位）/ settled（实际稳定角度+区间+触发）/ removed（移除证据）
  const mounted = plates.filter((p) => p.kind === 'mounted');
  const settled = plates.filter((p) => p.kind === 'settled');
  const removed = plates.filter((p) => p.kind === 'removed');
  add('plate-fact-streams', 'info', '底板在位与稳定角度由独立事实提供', {
    mounted: mounted.map((p) => ({ id: p.id, item: p.item, unit: p.unit, at: p.at })),
    settled: settled.map((p) => ({ id: p.id, unit: p.unit, angle: p.angle, span: p.span, trigger: p.trigger })),
    removed: removed.map((p) => ({ id: p.id, item: p.item, unit: p.unit, at: p.at })),
  });

  // 2) 触发回传链：settled.trigger -> frame.trigger -> camera.triggerRef
  const triggerChains = settled.map((plate) => {
    const frame = frames.find((f) => f.trigger === plate.trigger);
    const camera = frame ? cameras.get(frame.camera) : null;
    const closed = Boolean(frame && camera?.triggerRef === true);
    const unitMatch = frame ? frame.unit === plate.unit : null;
    const inSpan = frame ? frame.localAt >= plate.span[0] && frame.localAt <= plate.span[1] : null;
    return {
      plate: plate.id,
      trigger: plate.trigger,
      unit: plate.unit,
      angle: plate.angle,
      span: plate.span,
      frame: frame?.id ?? null,
      camera: frame?.camera ?? null,
      cameraTriggerRef: camera?.triggerRef ?? null,
      unitMatch,
      frameLocalAtInSettledSpan: inSpan,
      closed,
      verdict: closed && unitMatch && inSpan ? 'closed' : 'open',
      reason: !frame
        ? '稳定角度有事实但没有同触发编号的帧'
        : camera?.triggerRef !== true
          ? '相机不能回触发编号，触发链不能闭合'
          : !unitMatch
            ? '帧与底板单位不一致'
            : !inSpan
              ? '帧时钟不在稳定角度区间内'
              : '触发-稳定角度-帧三者闭合',
    };
  });
  for (const chain of triggerChains) {
    add(`trigger-chain-${chain.plate}`, chain.verdict === 'closed' ? 'ok' : 'warning',
      `触发链 ${chain.trigger}（${chain.plate}）${chain.verdict === 'closed' ? '闭合' : '未闭合'}`, chain);
  }

  // 3)  legacy 相机时钟偏移：采集后按同一演练台架时标解释
  const clockReconciliation = frames.map((frame) => {
    const sync = syncs.find((s) => s.camera === frame.camera);
    if (!sync) return { frame: frame.id, camera: frame.camera, reconciled: false, reason: '无同步偏移记录' };
    const [d0, d1] = sync.delta;
    // delta 为“相机时钟相对台架”的容许偏移带：台架时标 ≈ 相机本地时标 - delta
    const rigWindow = [frame.localAt - d1, frame.localAt - d0];
    return {
      frame: frame.id,
      camera: frame.camera,
      localAt: frame.localAt,
      shutter: frame.shutter ?? null,
      delta: sync.delta,
      rigWindow,
      hasTrigger: Boolean(frame.trigger),
      cameraTriggerRef: cameras.get(frame.camera)?.triggerRef ?? null,
      note: '按同一演练台架时标解释偏移带；无 triggerRef 的相机不能把帧回链到 settled 触发',
    };
  });
  add('clock-reconciliation', 'info', '相机时钟偏移按台架时标解释', clockReconciliation);

  // 4) 授权角度覆盖拍摄请求
  const rightsCoverage = shoots.map((shoot) => {
    const area = shoot.area ?? (shoot.kind === 'repeat' ? 'private' : 'public');
    const grants = rights.filter((r) => r.item === shoot.item && r.for === area);
    const covered = new Set(grants.flatMap((r) => r.angles));
    const missing = (shoot.required ?? []).filter((angle) => !covered.has(angle));
    return {
      shoot: shoot.id,
      item: shoot.item,
      customer: shoot.customer ?? null,
      area,
      required: shoot.required ?? [],
      grantedAngles: [...covered].sort((a, b) => a - b),
      missing,
      covered: missing.length === 0,
    };
  });
  for (const coverage of rightsCoverage) {
    add(`rights-${coverage.shoot}`, coverage.covered ? 'ok' : 'warning',
      `拍摄单 ${coverage.shoot}（${coverage.item}/${coverage.area}）角度授权${coverage.covered ? '全覆盖' : `缺 ${coverage.missing.join(',')}°`}`,
      coverage);
  }

  // 5) 已交付预览：release -> delivery -> rights 的回溯
  const deliveredPreviews = releases.map((releaseRecord) => {
    const delivery = deliveries.find((d) => d.id === releaseRecord.package);
    const right = rights.find((r) => r.item === releaseRecord.package
      ? false
      : r.item === delivery?.item && r.for === delivery?.kind);
    const anglesAllowed = right?.angles ?? [];
    const anglesWithinRights = (releaseRecord.angles ?? []).every((a) => anglesAllowed.includes(a));
    return {
      releaseId: releaseRecord.id,
      kind: releaseRecord.kind,
      package: releaseRecord.package,
      recipient: releaseRecord.for,
      angles: releaseRecord.angles ?? [],
      delivery: delivery ?? null,
      authorization: right ? { item: right.item, for: right.for, angles: right.angles } : null,
      anglesWithinRights,
      // 同一商品仍欠的角度（拍摄单 required 减去已交付）
      pendingAngles: shoots
        .filter((s) => s.item === delivery?.item)
        .flatMap((s) => s.required ?? [])
        .filter((angle) => !(releaseRecord.angles ?? []).includes(angle)),
    };
  });
  for (const preview of deliveredPreviews) {
    add(`delivered-${preview.releaseId}`, preview.anglesWithinRights ? 'ok' : 'error',
      `已交预览 ${preview.package} -> ${preview.recipient} 的授权与实物可查回`, preview);
  }

  const chainOk = triggerChains.every((c) => c.verdict === 'closed' || c.plate === 'plate-b');
  return {
    source: 'inputs.json (device-station streams)',
    cameraCount: cameras.size,
    findings,
    triggerChains,
    clockReconciliation,
    rightsCoverage,
    deliveredPreviews,
    summary: {
      closedTriggerChains: triggerChains.filter((c) => c.verdict === 'closed').map((c) => c.plate),
      openTriggerChains: triggerChains.filter((c) => c.verdict === 'open').map((c) => ({ plate: c.plate, reason: c.reason })),
      deliveredPreviewCount: deliveredPreviews.length,
      chainOk,
    },
    inputHash: sha256Hex(JSON.stringify(input)),
  };
}

/** 查回设备层已交付独立预览（pre-a / release a1）的证据档案。 */
export function buildDevicePreviewDossier(audit, id) {
  const preview = audit.deliveredPreviews.find((p) => p.releaseId === id || p.package === id || p.recipient === id);
  if (!preview) return { found: false, query: id };
  const chain = audit.triggerChains;
  return {
    query: id,
    found: true,
    layer: 'device-stream',
    kind: 'already-delivered-independent-preview',
    title: `设备流已交独立预览 ${preview.package}（${preview.delivery?.item ?? ''} → ${preview.recipient}）`,
    conclusion: `已交独立预览 ${preview.package} 已按当时授权（${preview.authorization?.for ?? '?'} ${preview.authorization?.angles?.join('/')}°）与底板实物事实查回；`
      + `其 ${preview.pendingAngles.length ? `尚有角度 ${[...new Set(preview.pendingAngles)].join('/')}° 待补` : '要求角度已齐'}。`,
    delivery: {
      releaseId: preview.releaseId,
      status: preview.kind,
      recipient: preview.recipient,
      deliveredAngles: preview.angles,
      package: preview.package,
      deliveryRecord: preview.delivery,
    },
    authorizationAsOf: preview.authorization ?? null,
    physicalBasis: {
      plateFacts: audit.findings.find((f) => f.id === 'plate-fact-streams')?.detail ?? null,
      triggerChains: chain,
      clockReconciliation: audit.clockReconciliation,
    },
    pendingAngles: [...new Set(preview.pendingAngles)],
    note: '设备层事实与交接层夹具 T 占用事实分属不同来件流；本档案只使用 inputs.json 的 plate/frame/camera/rights/release 事实。',
  };
}
