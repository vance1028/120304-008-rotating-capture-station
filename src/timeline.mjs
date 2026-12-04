import { canonical, isCredentialId, sha256Hex } from './util.mjs';

/**
 * 剧本时间线归一化。
 *
 * handover-scenario.json 的数组项格式：
 *   [合成时钟 at, 动作 kind, 办理人/来源 by, 对象 object, 可选凭据/参数 ...]
 *
 * 每个分支单独从共同前序 prefix 出发，接收同一份 commonFollowup，
 * 再叠加该分支特有的 observed。同刻事件按“业务相位”排序：
 *   授权/同意 -> 请求 -> 夹具占用开始 -> 采集取证 -> 领取交付 -> 释放归位 -> 撤回 -> 补注回执
 * 原始数组顺序与来源偏移全部保留在事件上，便于审计查回。
 */

/** 同一合成时钟刻度内的业务相位（越小越先办理）。 */
export const PHASE_ORDER = {
  moved: 5,
  'ready-to-retake': 9,
  'scope-authorized': 10,
  'joint-private-authorized': 11,
  'private-preview-confirmed': 12,
  'solo-delivery-change-signed': 13,
  'joint-fallback-confirmed': 14,
  'F-and-K-both-available-for-later-confirmation': 15,
  'receipt-still-open': 16,
  'new-shoot-request': 20,
  'actual-pickup-request': 21,
  'old-preview-received': 22,
  'actual-fixture-bind': 30,
  'actual-fixture-in-use': 31,
  'matched-angle-proof': 40,
  'captured-and-handed': 41,
  'actual-joint-pickup': 50,
  'partial-original-preview-receipt': 51,
  'actual-solo-pickup': 52,
  'actual-fixture-release': 60,
  'fixture-actual-return-after-preview': 61,
  'joint-authorization-withdrawal': 70,
  'amendment-receipt': 80,
};

export function phaseOf(kind) {
  return Object.hasOwn(PHASE_ORDER, kind) ? PHASE_ORDER[kind] : 90;
}

/**
 * 夹具生命周期事件的占用者（槽位号/拍摄单号）。
 * 位置元组约定为 [at, kind, 办理人/来源=占用槽位, 对象=夹具 T, ...]，
 * 例如 [22,"actual-fixture-in-use","joint","T"]；对象形态则按字段回退。
 */
export function fixtureOccupant(ev) {
  if (ev.object === 'T') return ev.by;
  if (ev.by === 'T') return ev.object;
  return ev.object ?? ev.by;
}

/** 把一条位置元组解析成结构化事件（保留 raw 原样）。 */
export function normalizeTuple(tuple, meta = {}) {
  if (!Array.isArray(tuple) || tuple.length < 4) {
    throw new Error(`非法事件元组: ${JSON.stringify(tuple)}`);
  }
  const [at, kind, by, object, ...rest] = tuple;
  if (typeof at !== 'number' || typeof kind !== 'string') {
    throw new Error(`事件缺少合成时钟或动作名: ${JSON.stringify(tuple)}`);
  }

  const objectArgs = rest.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  const arrays = rest.filter(Array.isArray);
  const scalars = rest.filter((x) => typeof x === 'string' || typeof x === 'number');

  const args = Object.assign({}, ...objectArgs);
  const credentials = [];
  const refs = [];
  for (const scalar of scalars) {
    if (isCredentialId(scalar)) credentials.push(scalar);
    else refs.push(scalar);
  }

  let window = null;
  let allowed = null;
  for (const arr of arrays) {
    if (arr.length > 0 && arr.every((x) => typeof x === 'number')) {
      window = arr.slice();
    } else if (arr.length > 0 && arr.every((x) => typeof x === 'string')) {
      const creds = arr.filter(isCredentialId);
      if (creds.length === arr.length) credentials.push(...creds);
      else allowed = arr.slice();
    }
  }

  return finalizeEvent({
    at, kind, by, object, args, allowed, window, credentials, refs, raw: tuple, meta,
    rig: object === 'T' || refs.includes('T') ? 'T' : null,
  });
}

/** prefix 使用命名字段对象形态：{at,kind,...字段}。 */
export function normalizeObjectEvent(record, meta = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)
    || typeof record.at !== 'number' || typeof record.kind !== 'string') {
    throw new Error(`非法对象事件: ${JSON.stringify(record)}`);
  }
  const { at, kind, ...fields } = record;
  const by = fields.by ?? fields.actor ?? fields.owner ?? fields.source ?? null;
  const object = fields.object ?? fields.clip ?? fields.rig ?? fields.slot ?? null;
  const credentials = [
    ...(typeof fields.credential === 'string' ? [fields.credential] : []),
    ...(Array.isArray(fields.credentials) ? fields.credentials : []),
  ].filter(isCredentialId);
  const refs = [];
  if (typeof fields.rig === 'string') refs.push(fields.rig);
  return finalizeEvent({
    at, kind, by, object, args: { ...fields },
    allowed: Array.isArray(fields.allowed) ? fields.allowed.slice() : null,
    window: Array.isArray(fields.window) ? fields.window.slice() : null,
    credentials, refs, raw: record, meta,
    rig: fields.rig === 'T' || object === 'T' ? 'T' : null,
  });
}

function finalizeEvent(parts) {
  const { meta = {}, raw } = parts;
  return {
    ...parts,
    rest: Array.isArray(raw) ? raw.slice(4) : [],
    stream: meta.stream ?? 'unknown',
    sourceIndex: meta.sourceIndex ?? -1,
    globalIndex: meta.globalIndex ?? -1,
    eventHash: sha256Hex(canonical({ raw, stream: meta.stream ?? null, sourceIndex: meta.sourceIndex ?? -1 })),
    seq: -1,
  };
}

/** 统一入口：自动识别元组 / 对象两种来件形态。 */
export function normalizeEvent(item, meta = {}) {
  return Array.isArray(item) ? normalizeTuple(item, meta) : normalizeObjectEvent(item, meta);
}

/** 构造某个分支的规范处理时间线（不修改 scenario 原文件）。 */
export function buildTimeline(scenario, branchIndex) {
  const branch = scenario.branches?.[branchIndex];
  if (!branch) throw new Error(`分支 ${branchIndex} 不存在`);

  const rawSources = [
    ...scenario.prefix.map((item, sourceIndex) => ({ item, stream: 'prefix', sourceIndex })),
    ...scenario.commonFollowup.map((item, sourceIndex) => ({ item, stream: 'commonFollowup', sourceIndex })),
    ...branch.observed.map((item, sourceIndex) => ({ item, stream: 'branch-observed', sourceIndex })),
  ];

  const events = rawSources.map((source, globalIndex) =>
    normalizeEvent(source.item, { ...source, globalIndex }));

  events.sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    const phaseDelta = phaseOf(a.kind) - phaseOf(b.kind);
    if (phaseDelta !== 0) return phaseDelta;
    return a.globalIndex - b.globalIndex;
  });

  events.forEach((event, seq) => {
    event.seq = seq;
  });

  return { branch, events };
}

export function loadScenarioFromPath(path) {
  // 延迟读文件，便于纯函数测试注入对象。
  return import('node:fs/promises').then((fs) => fs.readFile(path, 'utf-8')).then((text) => JSON.parse(text));
}
