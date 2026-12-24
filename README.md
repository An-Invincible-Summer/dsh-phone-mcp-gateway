# dsh-phone-mcp-gateway（0.2.6 补丁版）

> **这是什么**：[yegetables/dsh-phone-mcp-gateway](https://github.com/yegetables/dsh-phone-mcp-gateway) 的非官方补丁版（0.2.6）。原版 0.2.4 声明只兼容 DSH `<0.3.0-0`，在 DSH 0.3.x（如手机 dsh-Go 的 0.3.0-rc.2）上会被拒绝安装。本仓库在原版代码基础上做了两件事：
>
> 1. **放宽兼容范围**：`engines.dsh` 与 peer 依赖改为 `>=0.2.1-rc.2 <0.4.0-0`，可装进 DSH 0.3。插件用到的凭据、命令等接口在 0.3 未变，手机桥握手方式也未变，所以只是版本号放行，未改协议逻辑。
> 2. **收紧默认配置**（见下），装好即是保守姿态，不用再逐项关。
>
> 原作者若发布官方兼容版，建议优先切回原版。本仓库仅为方便安装而存在，代码仍遵循原 MIT 许可。

DSH 插件。把 Android 版 dsh-Go 的手机控制能力（读屏、点击、输入、打开应用等）作为标准 MCP Streamable HTTP 服务开放给外部 agent（opencode、Hermes、Claude Code 等）。

> 连不上、报 401/403/503、工具看不到？先看[排障手册](docs/TROUBLESHOOTING.md)。

## 快速安装

在手机 dsh-Go 的插件管理里手动添加插件，填：

```
github:An-Invincible-Summer/dsh-phone-mcp-gateway
```

装好后还必须写 token，否则网关拒绝一切请求（503）：

1. 在 DSH 凭据服务中写入 `DSH_PHONE_MCP_TOKEN`，用 32 字节以上的随机字符串。token 只存凭据库，不要写进配置文件明文，也不要发到聊天/仓库里。
2. 在 DSH 会话中执行 `/phone-mcp` 查看运行状态和可用地址；执行 `/phone-mcp config` 获取客户端配置片段（把其中的 token 换成你刚写的值）。
3. 外部 agent 用 `Authorization: Bearer <token>` 连接 `http://<手机IP>:3847/mcp`（默认端口 3847、路径 `/mcp`）。

## 0.2.6 新增：Userspace Tailscale（不用切 VPN）

Android 只允许一个 VPN 同时运行：手机开着代理（梯子）时，Tailscale app 拿不到 VPN 槽位，外部 agent 就连不进手机。0.2.6 让插件在 DSH 的 proot Linux 环境里以 `--tun=userspace-networking` 模式自己运行官方静态版 `tailscaled`：

- 不创建 TUN、不占 Android VPN 槽位，代理 app 照常开，两者共存；
- 它作为一个新节点（默认主机名 `voka-phone`）加入你的 tailnet，入站连接被转发到本机同端口，网关看到的来源是 `127.0.0.1`，已在收紧后的 `allowedCidrs` 内，不用放宽任何安全配置；
- 首次启动自动从 `pkgs.tailscale.com` 下载官方 arm64 静态包到 `/root/.dsh/tailscale/bin/`（约 34MB），节点状态持久化在 `/root/.dsh/tailscale/`，之后重启靠状态保持登录，不再需要 auth key；
- 进程退出自动重启（退避 5s→60s）；`/phone-mcp` 状态里能看到节点是否在线及其 100.x 地址。

启用方法：先在 Tailscale 管理后台生成一个 auth key（见下），写入 DSH 凭据库的 `DSH_TAILSCALE_AUTHKEY`（和 `DSH_PHONE_MCP_TOKEN` 一样，只进凭据库，不写配置文件、不发聊天）。插件检测到凭据写入后自动下载、启动并入网。没写 key 且从未入网时，插件不会下载任何东西，安静待命。

生成 auth key：打开 Tailscale 管理后台的 Keys 页（Settings › Keys），点 **Generate auth key**，Description 填 `voka-phone`，**Reusable 关**（一次性即可，状态会持久化）、**Ephemeral 关**（开了节点离线会被删除）、Expiration 选 1 天就够（只限制入网时间窗，不影响已入网节点），Pre-approved 若有该选项就打开，Tags 不填。点 **Generate key** 后立刻复制（只显示一次），直接写进手机 DSH 凭据库，不要发到任何聊天里。入网成功后，在后台 Machines 页找到 `voka-phone` 节点，点 ⋯ 菜单选 **Disable key expiry**，免得节点密钥约 180 天后过期掉线。

配置项在 `tailscale` 段：`enabled`（默认开）、`hostname`（默认 `voka-phone`）、`stateDir`（默认 `/root/.dsh/tailscale`，勿删，删了要重新入网）。

## 本补丁版的收紧默认配置

与原版默认相比，本版开箱即收紧：

| 项 | 本版默认 | 说明 |
| --- | --- | --- |
| `allowedCidrs` | 仅回环（`127.0.0.1/32`、`::1/128`）+ Tailscale（`100.64.0.0/10`、`fd7a:115c:a1e0::/48`） | 不再默认放行局域网私有网段；同 WiFi 的人连不上。要从局域网直连，自己把网段加回去 |
| `tools.clipboard` | 关 | 剪贴板读写默认不暴露 |
| `tools.calendar` | 关 | 日历读取默认不暴露 |
| `tools.chat`（`ask_dsh`） | 关 | 与手机 dsh 对话的通道默认关闭，它不走手机逐条确认，需要时再开 |
| `tools.screen` / `apps` / `notify` | 开 | 核心操控（读屏、点击、输入、打开应用、发通知）默认可用 |
| `tools.androidShell` / `diagnostics` / `allowUnknownTools` | 关 | 与原版一致，保守拒绝 |

其余安全机制与原版相同：未配置 token 时拒绝全部请求、Bearer token 常量时间比较、Origin 防 DNS 重绑定、手机端逐条确认弹窗保留。详见下方「安全模型」。

## 工作方式

```
外部 agent ──HTTP(S) / MCP──▶ 本插件（DSH 进程内，默认 0.0.0.0:3847/mcp）
                                  │  按行分隔的 JSON-RPC + hello 鉴权
                                  ▼
                       Android PhoneBridge（抽象 Unix 套接字，失败时退回 127.0.0.1 TCP）
```

- 插件读取 `bridge.json`（默认 `/var/lib/dsh-app/phone/bridge.json`）获取 PhoneBridge 的套接字名、TCP 端口和 token。文件轮换后自动重连。
- 每个外部 MCP 会话映射为一个手机侧调用者 `<clientName>@<来源IP>`，调用时注入 `dsh-go/phone-caller` 元数据。手机上的确认弹窗和“正在被控制”提示显示这个名字。
- 会话空闲超时、客户端断开或发送 `notifications/cancelled` 时，插件向手机发送 `dsh-go/phone-run-end`，释放手机控制权，并为下一次调用换新的 runId。
- 工具调用耗时较长时（如 `handoff`、等待手机确认），插件改用 SSE 响应并定期发送心跳，避免客户端超时。

## 安全模型

请求按以下顺序检查，任一项不通过即拒绝：

| 检查 | 不通过时 |
| --- | --- |
| 路径等于 `endpointPath` | 404 |
| `Origin` 头不存在，或其主机为 `localhost`、在 `allowedCidrs` 内、与请求的 `Host` 相同（防 DNS 重绑定） | 403 |
| 来源 IP 在 `allowedCidrs` 内 | 403 |
| 凭据库中已配置 `DSH_PHONE_MCP_TOKEN` | 503（未配置密钥时拒绝全部请求） |
| `Authorization: Bearer <token>` 与凭据一致（常量时间比较） | 401 |
| 工具在 `tools` 策略允许范围内 | 工具不出现在 `tools/list`，调用返回错误 |

- 密钥只存放在 DSH 凭据库。配置文件里的 `auth.token` 字段只接受空值，填入明文会被拒绝。
- 修改凭据后立即生效，无需重载插件。
- 手机端原有的逐条确认机制不受影响。

## 安装与配置

1. 在 DSH 中安装本插件。
2. 在 DSH 凭据服务中写入 `DSH_PHONE_MCP_TOKEN`（建议使用 32 字节以上的随机字符串）。
3. 在 DSH 会话中执行 `/phone-mcp` 查看运行状态和可用地址；执行 `/phone-mcp config` 获取客户端配置片段。

### 配置项

| 字段 | 默认值 | 生效方式 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `true` | 立即 | 开关 HTTP 监听 |
| `bindHost` | `0.0.0.0` | 重载 | 只通过 `adb forward` 访问时可改为 `127.0.0.1` |
| `port` | `3847` | 重载 | 监听端口 |
| `endpointPath` | `/mcp` | 重载 | MCP 路径 |
| `auth.credentialRef` | `DSH_PHONE_MCP_TOKEN` | — | 固定值 |
| `allowedCidrs` | 仅回环 + Tailscale（`100.64.0.0/10`、`fd7a:115c:a1e0::/48`），本补丁版已收紧 | 立即 | 留空则拒绝全部 |
| `tools.*` | 见下表 | 立即 | 改动后向已连接客户端发送 `notifications/tools/list_changed` |
| `session.idleTimeoutSec` | `300` | 立即 | 空闲多久释放手机控制权（30–3600） |
| `session.maxSessions` | `4` | 立即 | 最大并发会话数（1–16）；满了时踢掉最久未活动且没有进行中调用的会话；全部都在调用中则返回 503 |
| `session.heartbeatIntervalSec` | `15` | 立即 | SSE 心跳间隔（5–120） |
| `bridgeConfigPath` | `/var/lib/dsh-app/phone/bridge.json` | 重载 | PRoot 与 Direct 模式都能用默认值 |

### 工具策略

| 开关 | 默认 | 包含的工具 |
| --- | --- | --- |
| `screen` | 开 | `screen` `collect` `tap` `type` `scroll` `key` `tap_xy` `handoff` |
| `apps` | 开 | `apps` `open` `intent` |
| `notify` | 开 | `notify` |
| `clipboard` | 关（本补丁版收紧） | `clipboard` |
| `calendar` | 关（本补丁版收紧） | `calendar_list` |
| `chat` | 关（本补丁版收紧） | `ask_dsh`（插件自带，见下） |
| `androidShell` | 关 | `android_shell` |
| `diagnostics` | 关 | `diagnostics` |
| `allowUnknownTools` | 关 | 手机端将来新增、本插件尚未收录的工具 |
| `disabledTools` | `[]` | 按名字单独禁用，优先级高于以上开关 |

## 客户端配置

通用格式（`/phone-mcp config` 输出的就是这一段，地址按当前网络填好）：

```json
{
  "mcpServers": {
    "dsh-phone": {
      "type": "streamable-http",
      "url": "http://<手机IP>:3847/mcp",
      "headers": { "Authorization": "Bearer <YOUR_DSH_PHONE_MCP_TOKEN>" }
    }
  }
}
```

opencode（`opencode.json`）：

```json
{
  "mcp": {
    "dsh-phone": {
      "type": "remote",
      "url": "http://<手机IP>:3847/mcp",
      "headers": { "Authorization": "Bearer {env:DSH_PHONE_MCP_TOKEN}" }
    }
  }
}
```

通过 USB 连接时，可以先执行 `adb forward tcp:3847 tcp:3847`，再使用 `http://127.0.0.1:3847/mcp`。

## 开发

```sh
npm test
```

- 测试使用 Node 内置测试框架，`test/helpers/mock-phone-bridge.mjs` 模拟 Android PhoneBridge。
- `test/loader.mjs` 优先从本机安装的 `dsh` 中解析 `@deepseek-ai/schemastery` 与 `@deepseek-ai/dsh-credentials`；找不到时使用 `test/stubs/` 下的简化实现。可用环境变量 `DSH_NODE_MODULES` 指定路径。

## 和手机上的 dsh 对话（`ask_dsh`）

插件跑在手机的 dsh 引擎进程里，所以除了代理手机操控工具，它还能直接调 dsh 自己的会话服务，开一条真正的对话通道：

```
外部 agent ──ask_dsh(message)──▶ 插件 ──sessionController.prompt()──▶ 手机里的 dsh
                                   ◀──wait() 拿这一轮的助手记录──────┘
```

- **入参**：`message`（必填）、`session`（可选，dsh 会话 id）、`timeout_sec`（可选）
- **返回**：这一轮助手产生的文本，首行为 `[会话 id]`；等待超时会标注「以下是已产生的部分答复」
- **不走手机操控那条路**：不点屏幕、不弹确认框，也不占用手机任务租约
- **会话策略**：不填 `session` 时用插件自己的专用会话（首次自动新建并复用），不会动你正在聊的那个对话；想指定会话就在配置里填 `chat.sessionId`
- **依赖**：宿主 dsh 必须提供 `sessionController`（`prompt` / `wait` / `create`）。没有时 `ask_dsh` 不会出现在工具表里，`/phone-mcp` 也会提示一行原因
- **可取消**：客户端发 `notifications/cancelled` 或断开时，会 abort 等待并在支持时调用 `sessionController.cancel`

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `chat.sessionId` | 空 | 固定对话的 dsh 会话 id；留空用插件自建会话 |
| `chat.timeoutSec` | `300` | 单次最长等待（30–3600 秒） |
| `chat.allowNewSession` | `true` | 关闭后必须填 `chat.sessionId` |

## 已知限制

- `type` 工具的 `submit` 在 dsh-Go 的输入框上不一定生效（回车发送可能拿不到系统确认）。要发送消息请再点一次发送控件；这条通道不用于对话，对话请用 `ask_dsh`。
- 手机息屏/锁屏时 dsh-Go 会中止手机操控任务，`ask_dsh` 不受此限但仍需手机有电、引擎在跑。

## 兼容性

针对 DSH 0.2.2 系列的两处适配（0.1.1 起）：

1. **`apply` 必须 resolve 成 void。** Cordis 把插件回调的返回值当 effect 校验：返回对象会抛 `TypeError: Invalid effect`（只有函数、thenable、迭代器合法）。所以 `apply` 只转发，真正的初始化在 `start()` 里，由测试和调试调用。
2. **`ctx.credentials.resolve()` 返回 `{ value, source } | undefined`**，不是字符串。`lib/credentials.js` 两种形式都接受，避免把已配置的密钥误判成未配置（那样网关会一直返回 503）。

## 许可

MIT
