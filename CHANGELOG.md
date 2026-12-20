# 变更记录

版本号遵循 SemVer。每一项只记录对使用者有影响的变化。

## [0.4.1] - 2026-12-20

### 修复

- `dispatch` 支持 `mode: 'steer'`（及 `dispatch.mjs --steer`）的纯文字插入：steer 请求先在 `requests` 登记，被并入运行中回合时累积到 `turns.requesters`；`turn/end` 按 chat 去重，把该回合的最终回答发回每个参与的 chat。修复通过 `session/prompt(mode:'steer')` 发出 `accepted:true` 却因插件未登记请求而没有任何飞书回执的问题。直接调用 `session/prompt` 的 steer 仍然不会建立回执；请使用插件 dispatch 入口。新增 `smoke-steer` 覆盖。

## [0.4.0] - 2026-12-17

### 新增

- 出站音频：`POST /im-remote-control/send-audio` 与 `scripts/send-audio.mjs`；本机 Ogg Opus 以原生语音消息发送，其他音频以文件消息发送（≤30 MB，需 `im:resource` 权限）。
- 入站语音/音频识别：飞书 `audio` 或音频 `file` 下载后经 DeepSeek ASR 转写为文本进入会话；Ogg Opus/WAV ≤120 秒直接调用，超长/其他格式用 ffmpeg 转 16k WAV 分片；失败时回帖说明。需要 `DEEPSEEK_API_KEY`，音频发给 DeepSeek（按量计费）。
- 不支持的消息类型兜底文案改为「目前只支持文本、图片和语音/音频消息」；语音转写不执行 `/whoami`、`/approve` 等命令。

## [0.3.1] - 2026-12-17

### 修复

- 长回复不再在 3500 字符处截断：超过 8000 字符（或内容 JSON 超过 64 KB）时，按空行、换行、句号等自然边界自动拆成多条飞书文本消息并按顺序发送，不丢字符、不加截断标记；所有分片的消息 id 都进入引用路由，引用任意一条仍回到原会话。
- 同步更新 README / DESIGN；新增 `scripts/smoke-chunks.mjs`，并用真实飞书验证 create / reply 两条路径的长回复回环（13,510 字符 / 2 条、9,319 字符 / 2 条，逐字一致）。

## [0.3.0] - 2026-12-15

### 新增

- `dispatch` 支持图片：`POST /im-remote-control/dispatch` 的 body 增加可选 `images`（base64，最多 4 张、单张 ≤10 MB、总量 ≤16 MB，PNG/JPEG/GIF/WebP，按字节校验）；`scripts/dispatch.mjs` 支持重复的 `--image <路径>`。
- 入站图片另存到 `$DSH_HOME/im-remote-control-inbox/`（0700/0600，7 天清理），中控的 prompt 会带上路径，便于把原图转发给执行会话。
- DSH Web 网关的 browser-session cookie 支持：`src/web-auth.ts` 从 `$DSH_HOME/.credentials.yaml` 的 `client-connection/browser-session` secret 现签 cookie（authority 绑定，每次调用签 1 天有效期，不落盘）；`dispatch.mjs` 自动同时发送 cookie 与 Bearer。
- `scripts/smoke-web-auth.mjs`；rehearsal 覆盖带图 dispatch 的 202/400/413。

### 变更

- npm 包现在附带 `scripts/dispatch.mjs`、`docs/DESIGN.md`、`src/`、`CHANGELOG.md`。
- README/DESIGN：说明当前 DSH Web 网关对插件路由也要求 browser-session cookie；删除“插件路由绕过 GUI cookie”的旧说法。
- `dispatch.mjs` 每次按发现到的 host 端口现签 cookie，端口变化无需手工处理。

### 修复

- DSH 升级后 dispatch 返回 401（网关要求 cookie，而脚本只带 Bearer）：现在两者都带；缺 secret 时脚本明确报错退出。

## [0.2.1] - 2026-11-19

### 修复

- dispatch token 丢失自愈：任意一条允许的入站消息或 60 秒看门狗会把缺失/为空的 `~/.dsh/im-remote-control.token` 写回当前实例的 token；不抢占其他挂载的 token。

## [0.2.0] - 2026-11-07

### 新增

- 交互卡片：审批（批准一次/拒绝）与 `ask_user_question`（选项按钮，多选/自定义走 `/answer`）；卡片结算后原地更新。
- 引用回复路由：引用机器人的结果消息回复会回到产生该结果的会话，结果直接发主聊天。
- 图片输入：飞书图片与富文本图片作为 image part 投给模型（PNG/JPEG/GIF/WebP，≤10 MB，单条 ≤4 张）；需要模型支持图片输入。

### 修复

- 审批/提问竞速、超时、取消与卡片更新；消息类型字段与 `post` 消息格式兼容。

## [0.1.1] - 2026-11-06

### 变更

- 增加 npm Trusted Publishing 的 tag 触发发布流程（GitHub Actions、provenance）。

## [0.1.0] - 2026-11-06

### 初始发布

- 飞书直连长连接；消息进入 DSH 会话，回合结果回帖；`/whoami`。
- dispatch 路由（Bearer token + chat allowlist）。
- 审批转发（文本 `/approve` / `/deny`）；设置页；App Secret 只写不回显。
