# dsh-plugin-im-remote-control

用飞书（Lark）机器人远程控制一个 DSH 会话：消息进会话，回合结果回到聊天，`ask` 档的审批和 `ask_user_question` 提问都能在飞书里以卡片处理。

设计细节（状态机、竞速、卡片协议、容量与边界）见 [docs/DESIGN.md](docs/DESIGN.md)。

当前版本 **0.4.0**（2026-12-17）；版本说明与历史见 [CHANGELOG.md](CHANGELOG.md)。

> 当前版本只交付 **direct 模式**：插件自己持有飞书长连接，不需要公网 IP。微信接入和 gateway 冷启动模式**尚未交付**，代码保留但未启用（见「路线图」）。

## 功能

| 能力 | 说明 |
|---|---|
| 飞书长连接 | 插件进程内持有 WebSocket，不需要公网回调地址 |
| 私聊 / 群聊 | 私聊直接处理；群聊必须 @ 机器人 |
| 消息进会话 | 走 `sessionController.prompt`，模型看到的与桌面输入框一致，不绕过 session log |
| 回合回帖 | 回合结束把**最后一步**的 assistant 文本发回聊天；`dispatch` 来的任务带 `【会话名】` 首行 |
| 表情回执 | 收到消息贴 `Get`；会话正忙时贴 `OneSecond` |
| 分发接口 | 中控会话把任务投给任意会话（默认 queue，或 `--steer` 纯文字插入当前回合）；queue 可带图片；回复绑定由插件负责（Bearer token + chat allowlist） |
| 审批转发 | `ask` 档会话的审批以**卡片**发到飞书，点按钮或回 `/approve` / `/deny` 决定，与桌面弹窗竞速 |
| 卡片提问 | `ask_user_question`（选方案、计划确认）以**卡片**发到飞书，选项即按钮；多选/自定义用 `/answer` |
| 图片输入 | 飞书图片/富文本图片下载后作为 `image` part 投给模型（PNG/JPEG/GIF/WebP，单张 ≤10 MB，单条最多 4 张） |
| 语音/音频（入站） | 飞书语音/音频下载后经 DeepSeek ASR 转写为文本进入会话；失败时说明原因 |
| 音频发送（出站） | 本机音频上传后发到飞书：Opus 为原生语音消息，其他音频为文件消息（≤30 MB） |
| 引用回复路由 | 引用机器人某条结果回复时，消息回到**产生该结果的会话**，而不是中控 |
| 设置页 | 中控会话、允许用户、飞书凭据（只写 + 掩码状态 + 清除）、渠道开关、配置探测（设置 → 远程控制） |
| `/whoami` | 返回发送者 open_id，用于配置 allowlist |

未交付：文件（非图片/语音）、群聊语音、微信、gateway 冷启动、超限重试、多实例。

## 工作方式

```
飞书（私聊 / 群聊 @）
  │  WebSocket 长连接（插件持有，无公网地址）
  ▼
dsh-plugin-im-remote-control（Host）
  ├─ sessionController.prompt  → 目标会话新增一条 user 消息
  ├─ ctx.on('session/event')   → 回合结束把结论回帖
  ├─ ctx.on('approval/request')      → 卡片审批（按钮 / /approve /deny）
  ├─ ctx.on('user-questions/request')→ 卡片提问（选项按钮 / /answer）
  ├─ card.action.trigger             → 按钮点击结算，更新卡片
  └─ ctx.webServer                   → /dispatch（Bearer + 网关 cookie）/ /check / /status
```

- `requests: requestId → chat` 记录本次投递属于哪个聊天；`user/message` 事件里带回 `rpcId`，据此绑定 `turns: sessionId → { requesters, text }`。
- `mode: 'queue'` 在宿主里是 `agent.followup()`：每条消息自成一个回合。`dispatch` 的 `mode: 'steer'` 可把纯文字插进当前回合的 next-step；同一个回合可能先后登记多个请求（例如 queue + steer）。`turn/end` 按 chat 去重，把同一个最终回答回给每个参与的 chat；同一个 chat 的多个请求沿用该 chat 最早请求的 label 和引用目标。
- 只有插件登记过请求的回合才回帖；直接调用 `session/prompt`（包括 `mode: 'steer'`）不会建立飞书绑定；桌面里手动发起的回合也不受影响。
- **引用回复路由**：机器人结果消息会记进 `QuotedRoutes`（24h / 200 条）；引用它回复时，消息回到产生该结果的会话，且结果直接发主聊天。
- **中控回执抑制**：dispatch 后 120s 内，只剩中控会话自己的回合结果被当作「已派发」回声吞掉；执行会话和引用回复的结果照常发。

## 安装

```sh
# 从 npm 安装
dsh plugin --profile <profile> add dsh-plugin-im-remote-control

# 或者从 git checkout 安装：先装依赖并构建（lib/ 不入库）
cd /path/to/dsh-plugin-im-remote-control && npm install && npm run build
dsh plugin --profile <profile> add /path/to/dsh-plugin-im-remote-control
```

包的 `dsh.bundle.patch` 已经 **insert** 了插件行。profile 的 `cordis.patch.yml` 里只加一条**同 id 的覆盖行**（不要再 `insert` 一次：两条同 id 的行会各自挂载——两个飞书长连接、两份 token，而且设置页找不到这一行）：

```yaml
- id: dsh-plugin-im-remote-control
  name: dsh-plugin-im-remote-control
  config:
    feishu:
      appId: cli_xxxxxxxxxxxxxxxx
      appSecret: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
    controllerSessionId: session-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
    channels: [feishu]
    allowedChats:
      - oc_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
    allowedUsers:
      - name: 我自己
        openId: ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
    ack: true
    reply: true
```

覆盖行的 `config` 是**整体替换**而不是深合并，需要哪些键就写全。

然后**重启 DSH**：Host 半边只在启动时加载，配置改动也只在重启后应用到连接。之后可以在「设置 → 远程控制」里编辑同样的字段（设置页的改动同样需要重启才生效）。

### 飞书应用准备

1. 在[飞书开放平台](https://open.feishu.cn/app)创建**企业自建应用**，开启「机器人」能力。
2. 权限：接收消息（`im:message`、`im:message.group_msg`）、以应用身份发消息（`im:message:send_as_bot`）；发送本机音频（出站）还需要资源上传（`im:resource`）。
3. 事件订阅选**长连接**，订阅 `im.message.receive_v1`。这一步不需要公网地址。图片下载走「获取消息中的资源文件」，`im:message` 权限已够。
4. **回调配置**页把 `card.action.trigger` 也设为**长连接**（这是「卡片回传交互」，不在事件订阅页）。少了这一步，点卡片按钮会报 `200340`。
5. 发布版本，把机器人加进目标会话，或者在私聊里使用。
6. 用 `/whoami` 拿到自己的 open_id，填进 `allowedUsers`。

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `feishu.appId` / `feishu.appSecret` | 空 | 自建应用的凭据。设置页对 App Secret **读不到明文**：只显示「已配置（\*\*\*\*末四位）/ 未配置」，保存后不回显，留空表示不修改，另有「清除」 |
| `controllerSessionId` | 空 | 中控会话 ID；兼容旧字段 `sessionId` |
| `channels` | 未设置 = 飞书 | 支持的渠道列表；`[]` 表示不连飞书 |
| `allowedChats` | 无 | 允许的 chat_id 列表 |
| `allowedUsers` | 无 | `{ name, openId }` 列表；openId 会并入 `allowedOpenIds` |
| `allowedOpenIds` | 无 | 直接按发送者 open_id 限制 |
| `ack` | `true` | 收到消息是否贴表情回执 |
| `reply` | `true` | 回合结束是否回帖 |
| `enabled` | `true` | `false` 时不启动（连探测路由也不注册） |

旧字段 `appId` / `appSecret` / `sessionId` 仍然可用，优先级低于 `feishu.*` / `controllerSessionId`。

**访问控制是 fail-closed 的**：`allowedChats`、`allowedUsers`、`allowedOpenIds` 至少要配一项，否则插件只注册设置页的配置探测、不连飞书（日志 `no access control configured`），dispatch 和消息处理都不会启动。数组类型写错会直接报错，不会被当成「空 = 不限制」。首次配置可以先填自己的 open_id（或者临时一个 chat），重启后用 `/whoami` 校准。

共享配置文件 `$DSH_HOME/im-remote-control.json`（默认 `~/.dsh/im-remote-control.json`）可以作为兜底来源：`feishu.*`、`appId`、`appSecret`、`sessionId`、`allowedChats`、`allowedUsers`、`allowedOpenIds`、`channels`、`ack`、`reply`、`enabled`、`mode`。行里显式给出的值优先，数组类 allowlist 取并集。它主要服务两个场景：凭据不写进 profile 的部署，以及（尚未交付的）外部网关。

## 命令

| 命令 | 作用 |
|---|---|
| `/whoami` | 回复发送者的 open_id |
| `/approve <id>` | 批准一次审批（`allowed-once`） |
| `/deny <id>` | 拒绝一次审批（`rejected`） |
| `/answer <id> <文本>` | 回答提问；多选可用逗号分隔选项，自定义回答直接写文本 |

群聊里发命令也要 @ 机器人；私聊不需要。

## 审批转发

会话处于 `ask` 审批档时，需要确认的工具调用（例如写工作区外的文件）会把审批以交互卡片发到绑定的飞书会话：

```
需要审批 · bash          [批准一次] [拒绝]
会话：股票分析
工具：bash
允许本次操作使用 danger-full-access 权限：需要写入工作区外
审批 3fa9c1 · 120 秒内有效 · 也可回复 /approve 3fa9c1
```

第三行是提问方给的说明：有本地化文案就用本地化，没有才退回 `原因：<原始 reason>`。

| 操作 | 结果 |
|---|---|
| 点「批准一次」或 `/approve <id>` | `allowed-once`，只授权这一次 |
| 点「拒绝」或 `/deny <id>` | `rejected` |
| 回合被中止 / 请求撤销 | `cancelled` |
| 120 秒没人回 | 自动 `rejected`，并回帖告知 |

决定后卡片会原地更新成结果（已批准 / 已拒绝 / 已超时），按钮消失，避免重复点击。卡片发送失败时自动退回纯文本通知（仍可用 `/approve` / `/deny`）。

**和桌面竞速**：插件用 `prepend` 抢在浏览器应答器之前注册监听，所以两边同时在等，谁先决定谁生效。飞书先答时，桌面那个弹窗（连同被它占住的输入框）会被撤回；桌面先答时，飞书里的 id 随即失效（再回会得到「没有待审批的请求」）。

只有绑定过 chat 的会话才会转发审批（飞书消息投递进来的，或 `dispatch` 进来的）；桌面上手动发起的会话照旧走桌面弹窗。

注意：`never` 档的会话不会产生审批请求，这个功能只对 `ask` 档有意义。

## 提问转发

agent 调用 `ask_user_question`（选方案、确认计划、补充缺失信息）时，如果这一轮是从飞书投递进来的，问题会以卡片发到同一个 chat：

- **有选项**：每个选项一个按钮，点一下即作答；
- **多选**：卡片列出选项，回复 `/answer <id> 选项1,选项2`；
- **没有选项 / 想自由回答**：回复 `/answer <id> <文本>`。

```
需要你回答
1. 用哪个包管理器？
[A] [B]
请求 cd34ef · 300 秒内有效 · 自定义回答：/answer cd34ef <文本>
```

卡片 5 分钟内有效；超时只撤回卡片，桌面弹窗继续等（不会替你拒绝）。和审批一样，飞书先答会撤回桌面提示，桌面先答会把卡片改成「已在其他界面处理」。多个问题时，答完一个卡片会更新进度，全部答完才把结果交回模型。

`/answer <id>` 里的 id 就是卡片底部那个 id；它和审批 id 一样是 6 位十六进制。

## 引用回复

机器人发出的每条回合结果都会记住来自哪个会话（24 小时内、最多 200 条）。在飞书里**引用**那条消息再回复，消息会直接进入产生它的会话，而不是中控：

- `dispatch` 出去的任务问了一句「用哪种方式？」，你引用它回「3」——「3」进的是那个执行会话，不是中控；
- 中控只看到任务文字、看不到执行会话里的上下文，所以靠中控转发这类追问会断。

引用回复产生的**回合结果直接发主聊天**（不挂在引用线程里），所以一定看得见。

不引用、直接发的消息仍然进中控，由中控决定是否 dispatch。引用的是用户自己的消息（不是机器人的结果）时也仍然进中控。

## 本地路由与鉴权

| 路由 | 用途 | 鉴权 |
|---|---|---|
| `POST /im-remote-control/dispatch` | 中控把任务投给任意会话 | Web 网关 cookie + `Authorization: Bearer <token>`，且 `chatId` 必须在 `allowedChats` 里 |
| `POST /im-remote-control/check` | 设置页的只读配置探测（3 次飞书调用） | Web 网关 cookie + 自定义头 `x-imrc-check: 1` |
| `GET /im-remote-control/status` | 设置页读取「哪些字段已配置」 | Web 网关 cookie（只返回布尔值 + App Secret 掩码 `****abcd`） |
| `POST /im-remote-control/send-audio` | 把本机音频上传并发送到 allowlisted 会话（Opus→语音，其他→文件） | Web 网关 cookie + `Authorization: Bearer <token>`，且 `chatId` 必须在 `allowedChats` 里 |

`dispatch` 的 body 也可以带图片（最多 4 张、单张 ≤10 MB、总量 ≤16 MB）：

```json
{ "chatId": "oc_…", "sessionId": "session-…", "text": "…",
  "images": [{ "mediaType": "image/png", "data": "<base64>", "name": "a.png" }] }
```

字节是准绳：插件按 PNG/JPEG/GIF/WebP 嗅探，声明的 `mediaType` 必须一致。目标会话的模型必须支持图片输入，否则返回 400（`MODEL_DOES_NOT_SUPPORT_IMAGES`）。脚本用 `--image <路径>` 重复传图：

```sh
node scripts/dispatch.mjs <chat_id> <session_id> "<text>" [label] [message_id] --image /path/a.png
```

需要插入正在运行的回合时，用 `mode: 'steer'`；它只接受纯文字（带图返回 400），脚本用 `--steer`：

```sh
node scripts/dispatch.mjs <chat_id> <session_id> "<text>" [label] [message_id] --steer
```

steer 是 best-effort：赶上下一步边界就并入当前回合，否则成为下一轮；无论哪种，只要请求由插件登记，最终回答仍会回飞书。**不要用裸 `session/prompt` 的 `mode:'steer'` 来找飞书回执**——它绕过插件的 `requests`/`turns` 绑定，`accepted: true` 只表示会话收下了消息，插件不知道应回哪个 chat。`steer` 不接受 `images`。

入站图片会另存到 `$DSH_HOME/im-remote-control-inbox/`，中控的 prompt 里会带路径，转发时直接 `--image` 那个路径。

token 每次挂载随机生成，写到 `$DSH_HOME/im-remote-control.token`（0600，卸载即删）。[scripts/dispatch.mjs](scripts/dispatch.mjs) 会自动读它；手工调用必须自己带上。npm 安装后脚本位于 `node_modules/dsh-plugin-im-remote-control/scripts/dispatch.mjs`，仓库内是 `scripts/dispatch.mjs`。

**当前 DSH 的 Web 网关要求 browser-session cookie**（绑定 `Host: <authority>`、HMAC 签名），插件注册的这些路由也在网关之后，所以本地脚本除了 Bearer / 自定义头，还必须带上网关 cookie。`dispatch.mjs` 每次运行先 `discoverHost()` 找当前端口，再用 `$DSH_HOME/.credentials.yaml` 里 `client-connection/browser-session` 的 secret 现签一个 1 天的 cookie——端口变了会跟着新 authority 重新签，不依赖任何 cookie 文件；secret 缺失或格式不对时脚本直接报错退出。

`/check` 只发三个只读请求（换 token、机器人信息、会话列表），不改状态，所以没有加 token；它有 10 秒超时。`/status` 只回答「哪些字段已配置」和一个末四位掩码，任何请求都拿不到密钥明文。

### 语音/音频识别（入站）

飞书语音（`audio`）和音频文件（`file`，扩展名需为 `.opus/.ogg/.wav/.mp3/.m4a/.aac/.flac/.amr/.aiff/.aif/.caf/.webm`）会被下载后经 **DeepSeek ASR** 转写，转写文本进入会话；原音频不会进入模型。转写文本后会附一条来源备注（如「飞书语音，约 6.9 秒，自动转写」）。

- ASR 需要 `DEEPSEEK_API_KEY`：优先读环境变量，其次读 `$DSH_HOME/.credentials.yaml` 里的 `refs.DEEPSEEK_API_KEY`。没有 Key 时会回复「语音识别失败：未配置 DeepSeek ASR…」。
- 计费：DeepSeek ASR 按音频时长计费，当前 5 折价约 ¥0.39/小时（刊例 ¥0.78/小时）；音频会发送给 DeepSeek。日志不记录转写文本。
- 时长/格式：Ogg Opus 或 16-bit PCM WAV 且 ≤120 秒时直接调用；超过 120 秒或其它格式会用 `ffmpeg` 转成 16 kHz 单声道 WAV 并切成 ≤110 秒的分片（需要本机有 `ffmpeg`）。下载上限 30 MB。
- 普通命令（`/whoami`、`/approve` 等）不会从语音转写里执行；语音只作为对话输入。
- 群聊语音暂不处理（群聊规则要求 @ 机器人，而语音无法 @）；私聊支持。不支持的消息类型会回「目前只支持文本、图片和语音/音频消息」。

### 发送本机音频

出站能力，需要应用权限 `im:resource`（上传）和 `im:message`（发送）。body：

```json
{ "chatId": "oc_…", "path": "/absolute/path/audio.opus" }
```

`path` 必须是绝对路径、音频扩展名，文件 ≤30 MB。Ogg Opus 以 `file_type=opus` 上传并发送 `msg_type=audio`（原生语音）；其他音频以 `stream` 上传并发送 `msg_type=file`。脚本：

```sh
node scripts/send-audio.mjs <chat_id> <audio_path>
```

npm 安装后脚本位于 `node_modules/dsh-plugin-im-remote-control/scripts/send-audio.mjs`。脚本和 `dispatch.mjs` 一样带网关 cookie + Bearer token；需要插件重启加载新构建后路由才存在。入站语音/音频识别见上一节。

## 安全模型

- **飞书账号就是执行权**：allowlist 里的账号（或群里被 allowlist 允许的成员）能让 agent 执行 shell、读写文件。请给飞书账号开二次验证，并保持 allowlist 尽量小。
- **同一系统用户下的进程互相信任**：token、配置、会话日志都是 0600，能读它们的进程本来就能修改插件或配置；token 挡的是其他用户和随手脚本。
- **模型服务能看到消息内容和工具结果**：这些内容在对话上下文里，和桌面使用没有区别。
- **语音会发给 DeepSeek ASR**：入站语音/音频会下载到本机临时目录并发给 DeepSeek；需要 `DEEPSEEK_API_KEY`，按量计费；临时音频用后即删，日志不记录转写文本。
- **审批档决定有没有刹车**：从飞书驱动的会话建议用 `workspace-write` + `ask`；`danger-full-access` + `never` 等于让远程消息直接执行任何操作。

已实现的防护：allowlist fail-closed、dispatch Bearer token + chat allowlist、App Secret 只写且最多回末四位掩码、审批 120 秒超时拒绝（fail-closed）、跨 chat 不能批准别人的审批、日志不记录消息正文。

**web cookie 是浏览器会话凭证**：`scripts/dispatch.mjs`（以及随包附带的 `lib/web-auth.js`）会在本机读取 `$DSH_HOME/.credentials.yaml` 的 `client-connection/browser-session` secret，按当前 authority 现签 cookie；它不在仓库里，也不落盘、不打印。能读这个文件的同用户进程本来就拥有浏览器会话能力；这是同用户信任边界内的事，不要把 secret、token 或 cookie 交给不可信脚本。DSH 如果更改 cookie 格式或凭据存储位置，这个辅助需要同步更新。

DSH 的 GUI 认证（回环绑定、每进程随机启动 token、签名 browser-session cookie，未认证 401、跨站 403）现在也覆盖插件注册的 `/im-remote-control/*` 路由；插件在这层之上再要求 dispatch 的 Bearer token 和 `/check` 的自定义头。因此本地脚本调用这些路由都必须带网关 cookie（`dispatch.mjs` 会自动签发）。它们默认只出现在回环地址上；如果把 Host 绑到非回环地址，这些路由也会跟着暴露（`/status` 最坏泄露四个布尔值和末四位掩码）。

## 限制与已知问题

- **图片**：支持图片消息和富文本里的图片，按字节识别 PNG/JPEG/GIF/WebP；单张上限 10 MB、单条最多 4 张。下载失败/格式不支持/超限时会在文本里留一条说明，不会静默丢图。**模型必须支持图片输入**（`inputModalities` 含 `image`），否则宿主会拒绝并回「当前会话模型不支持图片输入」。
- **文件**（非图片、非音频）不会转发；**语音/音频消息已支持**（见上文「语音/音频识别（入站）」）。群聊语音仍受 @ 规则限制；不支持的类型会收到「目前只支持文本、图片和语音/音频消息」。
- **回帖只发最后一步**的 assistant 文本，过程叙述不发。**长回复不截断**：单条超过 8000 字符（且 `{"text":…}` 内容 JSON 超过 64 KB）时，按空行、换行、句号等自然边界自动分成多条飞书文本消息，按顺序连续发送；所有分片的消息 id 都会记入引用路由，引用任意一条仍能回到原会话。分片是独立消息，跨分片的 Markdown 代码块/表格会分开显示。飞书文本消息请求体上限是 150 KB（卡片/富文本 30 KB），分片远低于这两个上限。
- 回合以 `error` / `aborted` / `blocked` 等原因结束且没有文本时，会回一句「回合出错/被中止」，而不是静默。
- **一个实例只驱动一个 `sessionId`**；一个飞书应用只能有一条长连接（不要再同时跑外部 bridge）。
- 审批只对 `ask` 档生效；群聊里**被 allowlist 允许的成员**都能批准同一个群里的审批，要更严格就只配 `allowedUsers` 一个人。
- **插件重载会丢正在进行的回合的回帖绑定**：重载时如果还有 `dispatch` 在跑，那个回合的结果不会自动回到飞书。
- **引用路由表在内存里**（24h / 200 条）：重载后，重载前发出的结果消息不再路由；引用用户自己的消息也仍然进中控。
- 首次配置必须先给出一项 allowlist，否则插件不连飞书，`/whoami` 也用不了。
- 设置页的 App Secret 保存后不回显明文：只显示「已配置（\*\*\*\*末四位）」，Host 之外只出现这四个字符；要更换就粘贴新值，要删除点「清除」。
- **卡片按钮需要飞书回调配置**：开发者后台「回调配置」里的 `card.action.trigger` 必须设为长连接并发布版本；只订阅事件、不配回调时，点按钮会报 `200340`，但文本命令 `/approve`、`/deny`、`/answer` 仍然可用。

### 飞书接口频率限制

飞书开放平台对每个 API 按「应用 × 租户」限频，主流档位是 **1000 次/分钟 & 50 次/秒**，个别接口更低（10/20/100 次/分钟 或 1–100 次/秒），详见[频控策略](https://open.feishu.cn/document/server-docs/api-call-guide/frequency-control)。发送消息还有额外限制：**同一用户 5 QPS**，**同一群内所有机器人共享 5 QPS**；文本消息体最大 150 KB（[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)）。

超限时飞书返回 **HTTP 429 + `code: 99991400`**（部分旧接口是 400），响应头 `x-ogw-ratelimit-reset` 给出建议等待秒数；发消息接口也可能返回 `230020`。

本插件的用量：收消息走长连接**不消耗接口配额**；每条消息大约 1–2 次调用（贴表情 + 回帖），审批每条 1 次，设置页「检测配置」3 次。个人使用离上限很远。

**插件不做重试**：一旦触发限频，只会写一条 `reply failed` / `approval notify failed` 日志，那条回复就丢了。需要重试的话可以按 `x-ogw-ratelimit-reset` 等待后重发（`im/v1/messages` 还支持用 `uuid` 去重）。

## 运维

| 东西 | 位置 |
|---|---|
| 日志 | `$DSH_HOME/im-remote-control.log`（默认 `~/.dsh/im-remote-control.log`），0600 |
| dispatch token | `$DSH_HOME/im-remote-control.token`，0600；挂载时写入、卸载时删除，丢失时由下一条入站消息或 60s 看门狗重写 |
| 共享配置 | `$DSH_HOME/im-remote-control.json` |
| 入站图片暂存 | `$DSH_HOME/im-remote-control-inbox/`（0700，7 天后自动清理） |
| 持久化会话 | DSH 自己的 `$DSH_HOME/sessions/` |

`DSH_HOME` 环境变量优先，未设置时用 `~/.dsh`，和 DSH 的 home 解析一致。

**改配置要重启 DSH**（Host 代码只在启动时加载）；改设置页后同样要重启才应用到连接。设置页本身是客户端代码，更新插件后刷新浏览器即可。

排障：

| 现象 | 先看 |
|---|---|
| 飞书发消息没反应 | 日志里有没有 `admitted` / `ignored sender` / `ignored chat` |
| 回合结束没有回帖 | 这条回合是不是从飞书或 dispatch 发起的；日志里的 `bound` / `sent` |
| 引用回复没有回帖 | 日志有没有 `quoted reply` / `sent`；引用的结果是不是重载前发出的 |
| 图片没有进模型 | 会话模型是否声明 `inputModalities` 含 `image`；日志有没有 `image … download failed` 或「不支持图片输入」 |
| 点卡片按钮报 200340 | 飞书后台「回调配置 → card.action.trigger」是否长连接且已发布版本 |
| 没有收到审批 | 会话是不是 `ask` 档；这条回合有没有绑定 chat；日志 `approval <id> asked` |
| `/approve` 回「没有待审批的请求」 | id 抄错，或已超过 120 秒 |
| dispatch 返回 401 / token 文件不存在 | token 会由下一条消息或 60 秒看门狗重写（日志 `token file restored`）；若脚本报 `cannot mint the DSH web cookie`，检查 `~/.dsh/.credentials.yaml` 里的 `client-connection/browser-session` secret |
| dispatch 返回 401 且 body 是 `unauthorized` | 是 Web 网关在拦，不是插件：cookie 的 authority 与当前端口不一致，或 DSH 重启后端口变了——重新跑脚本即可（它会现签）；手工 curl 要带 cookie |
| 日志 `no access control configured` | 先配 `allowedChats` 或 `allowedUsers` 再重启 |

启停：把行 `disabled: true`（或 `enabled: false` 配置项）后重启；彻底移除用 `dsh plugin --profile <profile> remove dsh-plugin-im-remote-control`。

## 开发

```sh
npm run typecheck   # tsc --noEmit
npm run build       # lib/index.js + lib/client.js + lib/approval.js + lib/cards.js + lib/questions.js + lib/replies.js + lib/inbound.js + lib/images.js + lib/web-auth.js + lib/chunks.js + lib/send.js + lib/audio.js + lib/asr.js + lib/platform.mjs
npm run smoke       # 配置解析 + 审批 + 卡片 + 提问聚合 + 引用路由 + 入站/图片识别 + web 鉴权 + 长回复分片 + 音频发送 + 语音识别 + steer 回执 + 客户端渲染
npm run rehearsal   # 真实 mount 演练：假凭据 + 临时路径，验证 token/路由/鉴权/卸载（会连一次飞书）
npm run verify      # typecheck + build + smoke
```

产物：`lib/index.js`（Host）、`lib/client.js`（设置页）、`lib/approval.js`、`lib/cards.js`、`lib/questions.js`、`lib/replies.js`、`lib/inbound.js`、`lib/images.js`、`lib/web-auth.js`、`lib/chunks.js`、`lib/send.js`、`lib/audio.js`、`lib/asr.js`（状态机与纯函数，独立产物供测试）、`lib/platform.mjs`（脚本用的平台适配）；`icon.png` 是插件列表图标（256×256 PNG，宿主限制 ≤256 KiB）。`src/gateway/` 是暂停的网关源码，不构建、不随包发布。

目录：

```
src/index.ts          Host 半边：连接、投递、回帖、路由、审批/提问接线
src/approval.ts       审批状态机（短 id、超时、abort、竞速、撤回）
src/questions.ts      提问状态机（竞速、多题聚合、超时撤卡、/answer）
src/cards.ts          审批/提问卡片构造 + 按钮值解析
src/replies.ts        引用回复路由表 + 中控回执抑制规则
src/inbound.ts        入站内容解析（text / image / post / audio / 音频 file）
src/images.ts         图片格式嗅探 + 大小/数量上限
src/web-auth.ts       DSH Web 网关 cookie 签发（脚本调用本地路由用）
src/chunks.ts         回帖分片（自然边界、代理对安全、字节上限）
src/send.ts           按分片顺序调用飞书文本消息 API
src/audio.ts          本机音频上传 + 原生语音/文件消息发送
src/asr.ts            入站语音/音频 → DeepSeek ASR 转写
src/types.ts          手写的窄契约（只描述本插件用到的宿主接口）
src/client/           设置页（settings.section）
src/gateway/          暂停的网关源码（不构建）
src/platform/         平台适配（发现 host 端口、启动应用、登录服务）
scripts/              build / smoke / rehearsal / dispatch / send-audio / mode
docs/DESIGN.md        设计文档：架构、状态机、卡片协议、时限与边界
docs/HANDOFF.md       交接文档：设计决定、接口事实、未做事项
```

**类型策略**：Host 与 Client 各自声明本插件用到的那部分契约，不直接依赖 `@deepseek-ai/dsh-*` 的发布类型。好处是运行时隔离，代价是宿主升级不会让本仓库的 `tsc` 失败——手写契约会静默漂移，升级 DSH 后要按 `docs/HANDOFF.md` 里的接口事实抽查一遍。

## 路线图

1. **路由目录**：`~/.dsh/im-remote-control.routes.json` 记录会话名称、用途、关键词，中控每轮读它，不再靠标题猜。
2. 排队条数提示（现在只有表情）。
3. 微信接入（企业微信自建应用或微信客服，需要公网回调网关）。
4. gateway 冷启动模式：先补持久队列和按 chat 的回复绑定，再重新构建 `src/gateway/`。

## 卸载

```sh
dsh plugin --profile <profile> remove dsh-plugin-im-remote-control
```

然后删掉 profile `cordis.patch.yml` 里的覆盖行并重启 DSH。日志、token、共享配置文件可以直接删除。

## License

MIT
