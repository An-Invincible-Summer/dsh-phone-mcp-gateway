# DSH Phone MCP Gateway 排障手册

本手册适用于 `dsh-phone-mcp-gateway`（DSH 插件，把 Android dsh-Go 的手机控制能力以 MCP Streamable HTTP 暴露给外部 agent）。默认端口 `3847`，路径 `/mcp`，Bearer token 鉴权。

---

## 一、先分清是哪一层

| 症状 | 先查什么 |
| --- | --- |
| 请求直接 404 | URL 路径是否为 `/mcp`，端口是否为 `3847` |
| 请求 403 | `Origin` 头是否合法；来源 IP 是否在 `allowedCidrs` 内 |
| 请求 401 | `Authorization: Bearer` 是否与凭据库中的 token 一致 |
| 请求 503 | 是否已配置 token；并发会话是否已满 |
| `tools/list` 里没有某个工具 | 该工具是否在策略内（`clipboard`/`calendar`/`chat` 默认关） |
| 工具调用报错 | 同上，工具不在策略内 |
| 客户端连不上、超时 | dsh-Go 是否存活、Tailscale 节点是否在线、是否息屏/锁屏 |
| 手机没反应 | 无障碍服务是否仍开启；是否息屏/锁屏 |
| 状态查不到 | 在 DSH 会话执行 `/phone-mcp` 看运行状态（这是 DSH 命令，不是 MCP 端点） |

---

## 二、按状态码排障

安全检查按固定顺序执行：路径 → `Origin` → 来源 IP → token 是否配置 → Bearer 校验 → 工具策略。命中哪一步就返回对应状态码，后面的检查不再执行。

### 404 Not Found

**原因**：请求路径不对。

**处理**：
- 确认端点形如 `http://<host>:3847/mcp`，注意端口 `3847` 和路径后缀 `/mcp`。
- `/phone-mcp` 是 DSH 会话里的状态命令，不是 MCP 端点，不要把它当 MCP URL 用。
- 用 `/phone-mcp config` 获取客户端配置片段，直接对照其中的地址。

### 401 Unauthorized

**原因**：`Authorization: Bearer` 与凭据库中的 token 不一致。

**处理**：
- 确认请求头为 `Authorization: Bearer <token>`，注意 `Bearer` 后有一个空格，token 前后不要有多余空格或换行。
- token 只存在 DSH 凭据库 `DSH_PHONE_MCP_TOKEN` 中，核对客户端填的是不是你当初写入的那个值；忘了就重新生成一个写入凭据库，并同步改客户端。
- 配置文件里的 `auth.token` 只接受空值，不要把 token 写进配置文件明文。

### 403 Forbidden

**原因**：两种，按检查顺序区分。

1. **`Origin` 不合法**：客户端带了不被接受的 `Origin` 头。检查客户端/代理是否注入了 `Origin`，必要时去掉或改为允许的值。
2. **来源 IP 不在 `allowedCidrs`**：本补丁版默认 `allowedCidrs` 仅包含回环与 Tailscale 网段，**同 WiFi 局域网直连会被 403**。需要自行把对应网段加入 `allowedCidrs`，或改走 Tailscale / USB 转发（见第三节）。

### 503 Service Unavailable

**原因**：两种。

1. **未配置 token**：凭据库中没有 `DSH_PHONE_MCP_TOKEN`。在 DSH 凭据库中配置后重试。
2. **并发会话已满**：最大并发会话默认 `4`，满且都在调用中时返回 503。等待空闲会话释放（会话空闲超时默认 `300` 秒释放控制权），或降低并发。

---

## 三、连不上手机

### 局域网直连 403

默认 `allowedCidrs` 仅回环 + Tailscale 网段，同 WiFi 局域网直连会被 403。三种处理方式：

- 把所在网段加入 `allowedCidrs`（自行评估风险）；
- 走 Tailscale 访问；
- 用 USB：`adb forward tcp:3847 tcp:3847`，然后连 `http://127.0.0.1:3847/mcp`。

### Tailscale 节点离线

0.2.6 为 userspace 模式：`tailscaled` 跑在 proot 里，不占 Android VPN 槽位，节点默认名 `voka-phone`。

- 确认 `tailscaled` 在运行。
- 状态目录 `/root/.dsh/tailscale/` **勿删**，删了需要重新入网。
- auth key 写入凭据库 `DSH_TAILSCALE_AUTHKEY`。
- 入网后应在 Tailscale 后台对该节点 **Disable key expiry**，否则到期会掉线。

### Android 后台杀掉 dsh-Go

Android 可能杀掉 dsh-Go 进程，导致网关和 Tailscale 节点一起离线。

- 把 dsh-Go 设为**电池不受限**、**允许后台运行**、**自启动**。
- 进程被杀后无障碍服务可能被重置，需重新确认（见下条）。

### 息屏 / 锁屏

手机息屏或锁屏时，dsh-Go 会中止手机操控任务。保持屏幕常亮/解锁，或调整系统息屏时间后再试。

### 无障碍服务被重置

进程被杀后无障碍可能被重置。到系统设置中确认 dsh-Go 的无障碍服务仍处于开启状态，未开启则重新打开。

---

## 四、工具看不到 / 调用失败

- 工具是否出现在 `tools/list`、调用是否成功，取决于工具策略。
- 默认开关：`screen`、`apps`、`notify` **默认开**；`clipboard`、`calendar`、`chat` **默认关**。
- 不在策略内的工具**不会出现在 `tools/list`**，直接调用会**报错**。需要时在策略中开启对应工具。
- `type` 的 `submit` 不一定生效，输入后需再点一次发送控件。

---

## 五、安全自查清单

- [ ] token 只存在 DSH 凭据库 `DSH_PHONE_MCP_TOKEN`，未写入任何配置文件明文
- [ ] 配置文件中的 `auth.token` 为空值
- [ ] token 未出现在聊天记录、issue、仓库、日志或截图中
- [ ] `allowedCidrs` 只包含确实需要的网段，未图省事放开过大范围
- [ ] 对外暴露时确认 `Origin` 校验符合预期
- [ ] 不需要的工具（`clipboard`/`calendar`/`chat`）保持关闭
- [ ] Tailscale 节点已在后台 Disable key expiry
- [ ] `/root/.dsh/tailscale/` 未被清理

---

## 六、提 issue 前准备什么

请附上以下信息，便于定位：

1. **版本**：插件版本、dsh-Go 版本、Android 版本。
2. **状态码**：完整的 HTTP 状态码（404 / 401 / 403 / 503）。
3. **`/phone-mcp` 输出**：脱敏后的状态与地址信息。
4. **复现步骤**：从哪个客户端、用什么地址、什么操作触发。
5. **相关日志**：客户端与 dsh-Go 侧的错误信息（同样需脱敏）。

**不要贴**：token、auth key、真实 IP、节点名中的个人信息、完整配置文件内容。

提交前请再对照第五节的清单自查一遍。