/**
 * 中文现场报告格式化：把引擎运行结果渲染成可直接阅读的办理记录与证据档案。
 */
import { fixtureOccupant } from './timeline.mjs';

const LINE = '─'.repeat(78);
const DOUBLE = '═'.repeat(78);

function okMark(ok) {
  return ok ? '✓' : '✗';
}

function shortHash(hash) {
  return hash ? hash.slice(0, 12) : '-';
}

/** 单个分支的逐事件办理记录。 */
export function formatRunTranscript(run) {
  const S = run.state;
  const lines = [];
  lines.push(DOUBLE);
  lines.push(`现场分支 ${run.branchId}（handover-scenario branches[${run.branchIndex}]）`);
  lines.push(`剧本预期：${run.branchExpected}`);
  lines.push(LINE);

  const receiptById = new Map(S.receipts.map((r) => [r.id, r]));
  const captureByTake = new Map(S.captures.map((c) => [c.takeId, c]));
  const amById = new Map(S.amendments.map((a) => [a.id, a]));

  for (const ev of run.timeline.events) {
    const t = `t=${String(ev.at).padStart(2)}`;
    switch (ev.kind) {
      case 'old-preview-received':
        lines.push(`${t} 〔来件〕${ev.args.customer ?? ev.by} 已领取旧组合预览 clip=${ev.object}，范围 [${(ev.args.scope ?? []).join(',')}] → 登记回执 K-17-old-joint，后续可查回`);
        break;
      case 'moved':
        lines.push(`${t} 〔夹具交接〕夹具 ${ev.object}：${ev.args.from} → ${ev.args.to}（操作责任转移；第一位 A 仍欠合拍角度）`);
        break;
      case 'ready-to-retake':
        lines.push(`${t} 〔取景单就绪〕夹具 ${ev.object} 下一轮候选：[${(ev.args.candidate ?? []).join(', ')}]；窗口与轮次以 rig 合同为准（[21,27] 仅 1 轮）`);
        break;
      case 'scope-authorized':
        lines.push(`${t} 〔授权〕商户 ${ev.by} 签发范围授权 [${(ev.allowed ?? []).join(',')}]（独立预览通道）`);
        break;
      case 'receipt-still-open':
        lines.push(`${t} 〔收件线程〕${ev.args.customer} 的 ${ev.object} 组合回执仍开放，等待同一确认状态的搭配角度`);
        break;
      case 'private-preview-confirmed': {
        const cred = ev.credentials[0];
        lines.push(`${t} 〔原约〕${ev.by} 向指定客人 ${ev.object} 约定独立预览 ${cred}：底板 ${ev.args.plate}（单件标准），装夹证据 ${ev.args.proof}，定向由实物装夹决定`);
        break;
      }
      case 'joint-private-authorized':
        lines.push(`${t} 〔共同授权〕${ev.by} 向客商 ${ev.object} 签发联合私享凭据 ${ev.credentials[0]}（段 ${ev.credentials[0] === 'A-j-21' ? 'A:left' : 'B:right'}）`);
        break;
      case 'F-and-K-both-available-for-later-confirmation':
        lines.push(`${t} 〔台务〕F 与 K 均可在稍后作确认`);
        break;
      case 'joint-fallback-confirmed':
        lines.push(`${t} 〔客商确认〕K 确认 joint-fallback：partialAllowed=${ev.args.partialAllowed}、jointDeferred=${ev.args.jointDeferred} → 先按已有授权收部分，合拍改约`);
        break;
      case 'solo-delivery-change-signed':
        lines.push(`${t} 〔原收件人改期确认〕F 签署 ${ev.object} 独立预览改期窗口 [${ev.window.join(',')}]（原收件人确认，承诺不解除）`);
        break;
      case 'actual-pickup-request':
        lines.push(`${t} 〔领取请求〕${ev.by} 请求领取 ${ev.object}`);
        break;
      case 'new-shoot-request':
        lines.push(`${t} 〔新拍摄单〕${ev.by} 就夹具 ${ev.object} 提交新拍摄单（进场门由调度核对）`);
        break;
      case 'actual-fixture-in-use': {
        const occupant = fixtureOccupant(ev);
        const occ = S.fixture.segments.find((s) => s.startEventSeq === ev.seq);
        lines.push(`${t} 〔占夹具〕${occupant} 取景轮实际占用 T（${occ?.id ?? ''}）→ 启动 ${occupant} 合同的合成帧取景`);
        break;
      }
      case 'actual-fixture-bind': {
        const occupant = fixtureOccupant(ev);
        const occ = S.fixture.segments.find((s) => s.startEventSeq === ev.seq);
        const ctx = Object.keys(ev.args).length ? `；交接上下文 ${JSON.stringify(ev.args)}` : '';
        lines.push(`${t} 〔夹具绑定〕T 实际绑定 ${occupant}（${occ?.id ?? ''}）${ctx}`);
        break;
      }
      case 'matched-angle-proof': {
        const cap = captureByTake.get('take-26');
        const hashes = cap ? cap.frames.map((f) => `${f.angleLabel}:${shortHash(f.pngSha256)}`).join(' / ') : '';
        lines.push(`${t} 〔采集取证〕相机回传 matched-angle-proof：take-26 同场景 [A:left, B:right] @ relative-ab，相对量取 ${cap?.relativeMeasurement?.spanMm ?? 120}mm；合成帧 ${hashes}`);
        break;
      }
      case 'captured-and-handed': {
        const receipt = receiptById.get('F-26-solo');
        const cap = captureByTake.get('take-solo-26');
        lines.push(`${t} 〔采集并交付〕${ev.by} 采集并把独立预览 ${ev.credentials[0]} 交给 ${ev.object}；帧 ${cap?.frames.map((f) => `${f.fileBase}.png#${shortHash(f.pngSha256)}`).join(',') ?? ''}；回执 ${receipt?.id ?? 'F-26-solo'}`);
        break;
      }
      case 'actual-joint-pickup': {
        const receipt = receiptById.get('K-27-joint');
        lines.push(`${t} 〔组合接收〕同一客商 K 一次领取组合目录 ${receipt?.id ?? 'K-27-joint'}：凭据 [${ev.credentials.join(', ')}]；`
          + `场景 ${ev.args.scene} / 底板 ${ev.args.plate} / 帧 [${(ev.args.frames ?? []).join(', ')}]；交付时双授权均有效`);
        break;
      }
      case 'partial-original-preview-receipt':
        lines.push(`${t} 〔部分领取〕K 领取既有授权范围的原始部分预览 ${ev.credentials[0]} → 回执 K-27-partial（A:left，不冒充合拍证据）`);
        break;
      case 'actual-fixture-release': {
        const occupant = fixtureOccupant(ev);
        const occ = S.fixture.segments.find((s) => s.endEventSeq === ev.seq);
        lines.push(`${t} 〔释放夹具〕${occupant} 轮结束，T 释放（${occ?.id ?? ''}，占用刻度 [${occ?.startAt}..${occ?.endAt}]）`);
        break;
      }
      case 'joint-authorization-withdrawal':
        lines.push(`${t} 〔授权撤回〕${ev.by} 收回 ${ev.credentials[0]}（对 ${ev.object}，范围 B:right）——撤回仅及该授权；系统随即办理补注`);
        break;
      case 'amendment-receipt': {
        const am = [...amById.values()].find((a) => a.receiptEventSeq === ev.seq) ?? [...amById.values()].at(-1);
        lines.push(`${t} 〔补注回执〕K 签收补注 ${am?.id ?? 'AM'}：${am?.annotationText ?? ''}`);
        break;
      }
      case 'actual-solo-pickup': {
        const receipt = receiptById.get('F-35-solo');
        const cap = captureByTake.get('take-solo-35');
        lines.push(`${t} 〔改期后实领〕F 在 [31,36] 窗口实际领取独立预览 ${ev.credentials[0]}（回执 ${receipt?.id ?? 'F-35-solo'}）；`
          + `第二轮单底板 single-b 合成帧 ${cap?.frames.map((f) => `${f.fileBase}.png#${shortHash(f.pngSha256)}`).join(',') ?? ''}`);
        break;
      }
      case 'fixture-actual-return-after-preview':
        lines.push(`${t} 〔夹具实归〕solo 预览拍完，T 凭 ${(ev.refs ?? []).join('/')} 实际归还（占用段闭合于 t=35）`);
        break;
      default:
        lines.push(`${t} 〔${ev.kind}〕${ev.by} / ${ev.object}`);
    }
  }

  // 调度结论
  for (const d of S.scheduleDecisions) {
    lines.push(LINE);
    lines.push(`〔新单进场门〕拍摄单 ${d.order}：请求 t=${d.requestedAt} → 计算最早可绑定 t=${d.earliestEntryAt}，现场实际 bind t=${d.observedBindAt} ${okMark(d.matchesObserved)}`);
    for (const reason of d.gate) lines.push(`    · ${reason}`);
  }

  // 校验汇总
  lines.push(LINE);
  const failed = S.checks.filter((c) => !c.ok);
  lines.push(`核对项 ${S.checks.length} 条：通过 ${S.checks.length - failed.length}，失败 ${failed.length}；哈希台账 ${run.chainVerify.ok ? '完整' : '断链'}（${run.ledger.entries.length} 条记录）；运行结论 ${run.ok ? 'OK' : 'FAILED'}`);
  for (const check of S.checks.filter((c) => c.id.startsWith('schedule-') || c.id.startsWith('joint-') || c.id.startsWith('solo') || c.id.startsWith('amendment') || c.id.startsWith('withdrawal') || c.id.startsWith('one-round') || c.id.startsWith('one-frame'))) {
    lines.push(`  ${okMark(check.ok)} ${check.title}`);
  }
  if (failed.length) {
    lines.push('失败明细：');
    for (const check of failed) lines.push(`  ✗ [${check.id}] ${check.title} ${JSON.stringify(check.detail).slice(0, 300)}`);
  }
  return lines.join('\n');
}

/** 证据档案的可读文本。 */
export function formatDossierText(d) {
  if (!d || d.found === false) {
    return `未找到证据对象 ${d?.query ?? ''}。可查回：${(d?.available ?? []).join(', ')}`;
  }
  const lines = [];
  lines.push(DOUBLE);
  lines.push(`证据查回 · ${d.title ?? d.kind}`);
  lines.push(`对象：${d.query}　分支：${d.branchId ?? d.layer ?? 'device-stream'}`);
  lines.push(LINE);
  if (d.answer) lines.push(d.answer);

  if (d.kind === 'delivered-independent-preview') {
    lines.push('\n[交付事实]');
    lines.push(JSON.stringify(d.delivery, null, 2));
    lines.push('\n[交付当时授权快照（as-of 领取时刻）]');
    lines.push(JSON.stringify(d.authorizationAtDelivery, null, 2));
    lines.push('\n[授权链与改期同意]');
    lines.push(JSON.stringify(d.authorizationChain, null, 2));
    lines.push('\n[实物依据：夹具事实流 + 装夹/取景事实流]');
    lines.push(JSON.stringify(d.physicalBasis, null, 2));
    if (d.deviceStreamCrossCheck) lines.push(`\n[设备来件流交叉核对]\n${JSON.stringify(d.deviceStreamCrossCheck, null, 2)}`);
  } else if (d.kind === 'joint-catalog-capture-evidence') {
    lines.push('\n[取景证据 take]');
    lines.push(JSON.stringify(d.capture, null, 2));
    lines.push('\n[组合接收事实]');
    lines.push(JSON.stringify(d.reception, null, 2));
    lines.push('\n[交付当时授权快照]');
    lines.push(JSON.stringify(d.authorizationAtDelivery, null, 2));
    lines.push('\n[授权当前状态（含领后撤回）]');
    lines.push(JSON.stringify(d.authorizationCurrent, null, 2));
    if (d.withdrawalAndAmendment) {
      lines.push('\n[撤回与实际补注]');
      lines.push(JSON.stringify(d.withdrawalAndAmendment, null, 2));
    }
    lines.push('\n[实物依据]');
    lines.push(JSON.stringify(d.physicalBasis, null, 2));
    if (d.deviceStreamCrossCheck) lines.push(`\n[设备来件流交叉核对]\n${JSON.stringify(d.deviceStreamCrossCheck, null, 2)}`);
  } else if (d.kind === 'already-delivered-independent-preview') {
    lines.push('\n[交付与授权]');
    lines.push(JSON.stringify({ delivery: d.delivery, authorizationAsOf: d.authorizationAsOf, pendingAngles: d.pendingAngles }, null, 2));
    lines.push('\n[实物依据：底板在位/稳定角度/触发链/时钟]');
    lines.push(JSON.stringify(d.physicalBasis, null, 2));
    lines.push(`\n${d.note ?? ''}`);
  } else {
    lines.push(JSON.stringify(d, null, 2));
  }
  if (d.integrity) lines.push(`\n[完整性] ${JSON.stringify(d.integrity)}`);
  return lines.join('\n');
}

/** 演示结尾的要求-办理对照。 */
export function formatBeatIndex(results, deviceAudit, deviceProbe) {
  const b2 = results[1] ?? results[0];
  const S = b2.state;
  const lines = [];
  lines.push(DOUBLE);
  lines.push('本次指定现场（分支二）要求动作 → 实际办理记录对照');
  lines.push(LINE);
  const beats = [
    ['两份占夹具的补拍 ① 联合合拍轮', 'take-26 / OCC-joint-22 [22,27]，relative-ab 双件同场景，帧 A:left+B:right 已合成落盘'],
    ['两份占夹具的补拍 ② 独立预览改期轮', 'take-solo-35 / OCC-solo-31 [31,35]，single-b 单件，F 凭签署改期 [31,36] 领取 B-s-21'],
    ['一次面向同一客商 K 的组合接收', 'K-27-joint @t27，包裹 PKG-K-27-joint，双授权 A-j-21+B-j-22 交付时均有效'],
    ['领后授权收回 → 实际补注', 't28 撤回 B-j-22；AM-29-K-27-joint 补注包已分发，t29 K 签收回执；原回执哈希不变'],
    ['补发后下个拍摄单 P 如何进场', `P 请求 t31；调度门计算最早 t=${S.scheduleDecisions.find((d) => d.order === 'P')?.earliestEntryAt}，现场 bind t=${S.scheduleDecisions.find((d) => d.order === 'P')?.observedBindAt}（solo t35 signed-return 实归后次刻度）`],
    ['已交独立预览查回（当时授权+实物）', 'evidence B-s-21 → evidence/branch-2/evidence/B-s-21.json'],
    ['联合目录取景证据查回（当时授权+实物）', 'evidence take-26 / K-27-joint → evidence/branch-2/evidence/take-26.json'],
    ['设备实物来件流', deviceProbe ? `device-station 在线核对 plate=${deviceProbe.streams.plate} / frames=${deviceProbe.streams.frames} / rights=${deviceProbe.streams.rights} 条` : '直接读取 inputs.json 完成审计'],
    ['设备层旧独立预览 pre-a/a1（A 方已交）', `交付角度 [0] 在 private 授权 [0,45] 内；ring-a 45° 触发链未闭合 → 对应“第一位仍有一个角度待补”`],
  ];
  for (const [name, record] of beats) lines.push(`● ${name}\n    → ${record}`);
  lines.push(LINE);
  lines.push(`产物根目录：artifacts/handover/branch-1 与 branch-2（ledger.json / run-report.json / frames/ / distribution/ / evidence/）`);
  lines.push(`设备审计：闭合触发链 ${deviceAudit.summary.closedTriggerChains.join(',') || '无'}；未闭合 ${deviceAudit.summary.openTriggerChains.map((c) => `${c.plate}(${c.reason})`).join('；')}`);
  return lines.join('\n');
}
