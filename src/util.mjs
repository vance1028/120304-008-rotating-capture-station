import crypto from 'node:crypto';

/**
 * 确定性工具：哈希、规范 JSON、ID 规则。
 * 整个演练不依赖任何第三方包，保证离线可复跑。
 */

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** 键排序的规范序列化，使同一事实在任何插入顺序下哈希一致。 */
export function canonical(value) {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Uint8Array)) {
      return Object.keys(val)
        .sort()
        .reduce((out, k) => {
          out[k] = val[k];
          return out;
        }, {});
    }
    return val;
  });
}

/** 本剧本里授权/内容凭据的形态：A-j-21、B-s-21、B-j-22 等。 */
export const CREDENTIAL_RE = /^[AB]-[js]-\d{2}$/;

export function isCredentialId(value) {
  return typeof value === 'string' && CREDENTIAL_RE.test(value);
}

/** 带哈希链的追加式台账：每条 operating record 都链接前一条。 */
export class HashLedger {
  constructor() {
    this.entries = [];
  }

  record(kind, payload = {}, meta = {}) {
    const seq = this.entries.length;
    const prevHash = seq === 0 ? '0'.repeat(64) : this.entries[seq - 1].hash;
    // 存快照而非引用：后续业务状态（如授权撤回）不得改写已入账事实。
    const snapshot = JSON.parse(JSON.stringify(payload ?? {}));
    const hash = sha256Hex(canonical({
      seq,
      kind,
      at: meta.at ?? null,
      ref: meta.ref ?? null,
      payload: snapshot,
      prevHash,
    }));
    const entry = { seq, kind, at: meta.at ?? null, ref: meta.ref ?? null, payload: snapshot, prevHash, hash };
    this.entries.push(entry);
    return entry;
  }

  verify() {
    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      const expectedPrev = i === 0 ? '0'.repeat(64) : this.entries[i - 1].hash;
      if (entry.prevHash !== expectedPrev) {
        return { ok: false, at: i, reason: 'prevHash 断链' };
      }
      const recomputed = sha256Hex(canonical({
        seq: entry.seq,
        kind: entry.kind,
        at: entry.at,
        ref: entry.ref,
        payload: entry.payload,
        prevHash: entry.prevHash,
      }));
      if (recomputed !== entry.hash) {
        return { ok: false, at: i, reason: '记录哈希不一致' };
      }
    }
    return { ok: true, count: this.entries.length };
  }
}

export function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}
