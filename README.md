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
