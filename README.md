# 商品转台摄录的换件隔离与素材交付

使用 Node.js 24 和 npm。设备标识、工况和往来订单均为本地合成资料。

## 现场资料

`cameras` 的 `triggerRef` 表示对应相机能否回触发编号。 `plate` 的 `settled` 标识实际稳定角度，`mounted` 与 `removed` 为独立台面证据。 `sync` 的 `delta` 为相机时钟相对台架的容许偏移；`frames` 只含素材 ID 与必要身份元数据。 `rights` 取授权范围，`deliveries` 记录已有预览资料。

`shoots` 的 `required` 为预览请求角度，公开仍须各角度有 rights；`release` 的 `delivered` 表示收件端已领取的素材。相机 `delta` 区间在采集后以同一演练台架时标解释。

## 本地设备通讯

合成设备可在不同终端独立运行。同一资料可拆成各自的 JSON 文件，保留所需的来件流。默认监听 127.0.0.1 的临时端口，启动时输出端口 JSON。第二个参数可指定本地端口。

    node tools/device-station.mjs inputs.json
    npm test

从 GET /events 读取来件，以 stream 标明资料顶层的数组名。after 是已读取条数，从 0 开始，limit 为本页最多读多少条。该端点返回 stream、items、next、complete。items 每项有 offset 和原 event。偏移用于重复读取，不是设备动作号或时间。

向 POST /commands 发送 JSON，包含请求 id 和 data。替身把原始来件输出到标准输出，用 HTTP 202 及同一个 id 回复 received。这只是传输收讫；设备实况和动作结果以各业务来件为准。

## 交付场景来件

handover-scenario.json 单独用来联调。prefix 按数组顺序到达，branches 中的两组后续只分别发生。T 一个窗口仅做一次取景，组合用途和独立取景各留原承诺。private-preview 的授权不能自动当公开目录，授权接收和实显素材按各分支事实办理。

## 取景交接与分发引擎（Node.js，合成帧，无视频）

`src/` 是在上述来件流之上的本地交接分发系统，全部使用 Node 24 内置模块（`node:http`、`node:crypto`、`node:zlib`、`node:fs`），无第三方依赖。合成帧只生成**静态帧**：每帧同时产出带取证标注的 SVG 示意图和手写 PNG 编码的确定性光栅帧（含 sha256 清单），不生成、不读取、不编辑任何视频。

### 命令

```bash
npm run demo                                   # 办理两个分支，写 artifacts/handover/
npm run evidence -- B-s-21                     # 查回独立预览证据（默认分支 2）
npm run evidence -- take-26 --branch 2 --json  # 联合目录取景证据（JSON）
npm run evidence -- pre-a                      # 设备流里 A 方已交独立预览
npm run desk                                   # 交接台 HTTP，默认 127.0.0.1:8787
node tools/handover-desk.mjs handover-scenario.json 0   # 随机端口，首行输出 {"port":...}
npm test                                       # 设备站 + 引擎/证据/HTTP 共 13 项测试
```

`npm run demo` 会先实际启动 `tools/device-station.mjs`（临时端口）分页核对 `inputs.json` 的 plate/frames/rights 来件流，再运行两个分支；设备站不可用时回退为直接读文件审计。

### 两个分支（同一份共同前序 + commonFollowup，各自只发生一次）

| 分支 | 现场选择 | 关键办理 | P 单进场 |
| --- | --- | --- | --- |
| branch-1 改约兜底 | 唯一一轮 [21,27] 给 solo（single-b） | F 在 t=26 按期实领 `B-s-21`；K 凭 `A-j-21` 收 `K-27-partial`（A:left）并确认合拍改约；t=28 撤回 `B-j-22` 后办线程补注 `AM-29-joint-thread`（t=29 签收） | 请求 t=31、夹具 t=27 已释放 → bind t=31 |
| branch-2 同意改期 + 联合实拍（题面主现场） | F 在 t=22 签署 solo 改期窗口 [31,36]，第一轮给 joint（relative-ab） | 补拍① `take-26`（t=22–27，A:left+B:right 同场景同一次相对量取）→ K 在 t=27 一次组合接收 `K-27-joint`（双授权交付时均有效）；t=28 领后撤回 `B-j-22` → 实际生成补注 `AM-29-K-27-joint`（撤 B:right、留 A:left，原回执哈希不变），t=29 签收；补拍② `take-solo-35`（t=31–35，single-b）→ F t=35 实领 `F-35-solo`，夹具 signed-return 归位 | P 请求 t=31，t=31–35 被已承诺 solo 占用 → 最早/实际 bind t=36 |

### 业务规则在代码里的落点

- **两条事实流分离**：夹具 T 的占用/绑定/释放/归位只来自 `actual-fixture-*` 夹具事件流（`src/engine.mjs` 的 `fixture.segments` 离散刻度状态机）；样品在位、稳定角度、触发链、时钟偏移、授权与已交预览来自 `inputs.json` 的 plate/cameras/frames/sync/rights/release 流（`src/device-audit.mjs`，经 device-station HTTP 分页同源核对）以及剧本里的 setup proof / matched-angle-proof。取景记录在两处事实交叉引用，互不推断。
- **一轮容量与底板互斥**：`rig.rounds=1`、`usableSpan=[21,27]` 由核对项 `one-round-before-deadline` 强制；solo 合同只能用 `single-b` 单件标准底板，joint 只能用 `relative-ab` 双件同装并记录同一次相对量取（默认 120mm/间距 64mm 的确定性合成量）；核对项 `one-frame-cannot-serve-both-contracts` 禁止一次取景同时兑现两份原约。角度定向（B:right=R/45° 等）登记为实物装夹规格，帧画面据此渲染。
- **授权 as-of 查回与有限撤回**：每份回执保存领取时刻的授权快照；`stateAtDelivery` 只按 `at <= 领取时刻` 且撤回时刻晚于领取判定。撤回逐条凭据生效：t=28 撤回 `B-j-22` 只影响 K 的联合私享 B:right，`A-j-21` 与对 F 的 `B-s-21` 不受影响（有专门核对与测试）。
- **承诺与改期**：`private-preview-confirmed` 登记 B→F 的 `B-s-21` 原约；改到下一轮必须有原收件人 F 的 `solo-delivery-change-signed`（窗口 [31,36]），引擎校验交付时刻落在窗口内且签署人就是原收件人。两方联合私享同意不解除独立预览承诺。
- **领后撤回的实际办理**：撤回处理器发现回执 `K-27-joint` 含被撤范围时，立即生成补注包（变更项、保留范围、原帧哈希、原回执哈希）写入 `distribution/AM-*.addendum.json` 并进入 outbox；t=29 的 `amendment-receipt` 把补注标记为已签收。另导出 `redeliverReceipt(run, receiptId, reason)` 支持“重新交付”新版本包裹（有测试）。
- **新拍摄单进场门**：`src/engine.mjs` 终局调度按离散刻度构建占用集合（排除 P 自身 bind 段），从请求刻度起找第一个空闲刻度，并与现场 `actual-fixture-bind P` 事实对账；branch-1=31、branch-2=36 均一致。
- **哈希台账**：引擎所有业务记录进入 `HashLedger`（sha256 前链 + 快照 payload，事后状态变更不改写已入账事实），运行结束校验链完整性；回执与补注各自带记录哈希，补注引用并核对原回执哈希。

### 证据查回 id（`node tools/evidence.mjs <id>` 或 `GET /evidence?id=&branch=`）

`B-s-21`（独立预览，branch-2 落到 F-35-solo / branch-1 落到 F-26-solo）、`F-26-solo`、`F-35-solo`、`take-26`、`K-27-joint`、`K-27-partial`、`K-17-old-joint`（t=17 旧组合片段）、`A-j-21`、`B-j-22`、`AM-29-K-27-joint`、`AM-29-joint-thread`、`P`、设备层 `pre-a`/`a1`。档案同时给出交付当时授权快照、后续撤回/补注、夹具占用段、装夹场景与帧哈希、设备触发链审计（plate-f/t5/c-new/f3 闭合；plate-b/t4 无同触发帧，对应 A 方 ring-a 45° 仍待补）。

### 产物布局（`artifacts/handover/`，已在 .gitignore）

```
index.json                         # 两分支摘要 + 题面要求动作对照
branch-1/ branch-2/
  ledger.json                      # 哈希台账条目 + 全部核对 + 调度结论 + 夹具段
  run-report.json                   # 完整运行结果（帧字节不入库）
  device-audit.json                # inputs.json 设备事实审计
  frames/                          # 每帧 .svg + .png + frames-manifest.json（sha256）
  distribution/                    # 每个回执的包裹 JSON、补注 addendum、outbox.json
  evidence/<id>.json               # 可查回证据档案
```

HTTP 交接台的 `/events` 与 device-station 同一分页协议（`stream` 可取 `prefix`、`commonFollowup`、`branch-1-observed`、`branch-2-observed`）；`POST /commands` 收 `{id,data}` 回 202 `{kind:'received',id}`，办理结果经 `GET /commands/:id`、`/runs`、`/runs/:branch/ledger`、`/evidence` 读取。
