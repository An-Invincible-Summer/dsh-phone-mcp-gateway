# dsh-phone-mcp-gateway (0.2.6 Patched Version)

> **What is this**: An unofficial patched version (0.2.6) of [yegetables/dsh-phone-mcp-gateway](https://github.com/yegetables/dsh-phone-mcp-gateway). The original version 0.2.4 declares compatibility only with DSH `<0.3.0-0`, resulting in installation refusal on DSH 0.3.x (such as mobile dsh-Go 0.3.0-rc.2). This repository makes two changes to the original codebase:
>
> 1. **Relaxed compatibility range**: `engines.dsh` and peer dependencies are changed to `>=0.2.1-rc.2 <0.4.0-0`, allowing installation on DSH 0.3. The credential, command, and other interfaces used by the plugin have not changed in 0.3, nor has the phone bridge handshake method, so this is merely a version number allowance without altering protocol logic.
> 2. **Tightened default configuration** (see below), ensuring a conservative posture immediately after installation without needing to disable features individually.
>
> If the original author releases an official compatible version, it is recommended to switch back to the original. This repository exists solely for installation convenience, and the code remains under the original MIT license.

A DSH plugin. It exposes Android dsh-Go's phone control capabilities (screen reading, clicking, input, opening apps, etc.) as a standard MCP Streamable HTTP service to external agents (opencode, Hermes, Claude Code, etc.).

> Connection issues, 401/403/503 errors, or tools not visible? Check the [Troubleshooting Manual](docs/TROUBLESHOOTING.md) first.

## Quick Installation

Manually add the plugin in the dsh-Go mobile app's plugin management section by entering:

```
github:An-Invincible-Summer/dsh-phone-mcp-gateway
```

After installation, you must still write a token; otherwise, the gateway will reject all requests (503):

1. Write `DSH_PHONE_MCP_TOKEN` in the DSH credentials service using a random string of at least 32 bytes. The token should only be stored in the credential store; do not write it in plaintext in config files, and do not share it in chats or repositories.
2. Execute `/phone-mcp` in a DSH session to view running status and available addresses; execute `/phone-mcp config` to get the client configuration snippet (replace the token in it with the value you just wrote).
3. External agents connect to `http://<PhoneIP>:3847/mcp` (default port 3847, path `/mcp`) using `Authorization: Bearer <token>`.

## New in 0.2.6: Userspace Tailscale (No VPN Switching Required)

Android allows only one active VPN at a time: if the phone is running a proxy (VPN), the Tailscale app cannot acquire the VPN slot, preventing external agents from connecting to the phone. In 0.2.6, the plugin runs the official static `tailscaled` binary in userspace networking mode (`--tun=userspace-networking`) within DSH's proot Linux environment:

- It does not create a TUN device or occupy the Android VPN slot, allowing proxy apps to run normally alongside it;
- It joins your tailnet as a new node (default hostname `voka-phone`), forwarding inbound connections to the same port on the local machine. The gateway sees the source as `127.0.0.1`, which is already within the tightened `allowedCidrs`, requiring no relaxation of security configurations;
- On first startup, it automatically downloads the official arm64 static package (approx. 34MB) from `pkgs.tailscale.com` to `/root/.dsh/tailscale/bin/`. Node state is persisted in `/root/.dsh/tailscale/`, maintaining login status across restarts without requiring an auth key again;
- Automatic restart upon process exit (backoff 5s→60s); the `/phone-mcp` status displays whether the node is online and its 100.x address.

How to enable: First, generate an auth key in the Tailscale admin console (see below) and write it to `DSH_TAILSCALE_AUTHKEY` in the DSH credential store (like `DSH_PHONE_MCP_TOKEN`, it goes only into the credential store, not config files or chats). Once the plugin detects the credential, it automatically downloads, starts, and joins the network. If no key is written and the node has never joined, the plugin will not download anything and will remain idle.

Generating an auth key: Open the Keys page in the Tailscale admin console (Settings › Keys), click **Generate auth key**, enter `voka-phone` for Description, turn **Reusable off** (one-time use is sufficient since state is persisted), turn **Ephemeral off** (enabling this causes nodes to be deleted when offline), select 1 day for Expiration (this only limits the join window, not existing nodes), turn on Pre-approved if available, and leave Tags empty. After clicking **Generate key**, copy it immediately (it is shown only once) and write it directly to the phone's DSH credential store; do not share it in any chat. After successfully joining, find the `voka-phone` node in the Machines page of the admin console, click the ⋯ menu, and select **Disable key expiry** to prevent the node key from expiring and disconnecting after approximately 180 days.

Configuration options are in the `tailscale` section: `enabled` (default on), `hostname` (default `voka-phone`), `stateDir` (default `/root/.dsh/tailscale`, do not delete; deleting requires re-joining).

## Tightened Default Configuration in This Patch

Compared to the original defaults, this version is tightened out-of-the-box:

| Item | Default in This Version | Description |
| --- | --- | --- |
| `allowedCidrs` | Loopback only (`127.0.0.1/32`, `::1/128`) + Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) | No longer allows private LAN segments by default; people on the same WiFi cannot connect. To allow direct LAN connection, add the segment back yourself |
| `tools.clipboard` | Off | Clipboard read/write is not exposed by default |
| `tools.calendar` | Off | Calendar reading is not exposed by default |
| `tools.chat` (`ask_dsh`) | Off | The channel for chatting with the phone's dsh is disabled by default, as it does not go through per-action phone confirmation; enable only when needed |
| `tools.screen` / `apps` / `notify` | On | Core controls (screen reading, clicking, input, opening apps, sending notifications) are available by default |
| `tools.androidShell` / `diagnostics` / `allowUnknownTools` | Off | Consistent with the original version, conservatively rejected |

Other security mechanisms are identical to the original: rejects all requests if no token is configured, constant-time comparison for Bearer tokens, Origin check against DNS rebinding, and retention of per-action confirmation popups on the phone side. See "Security Model" below for details.

## How It Works

```
External agent ──HTTP(S) / MCP──▶ This Plugin (in-process in DSH, default 0.0.0.0:3847/mcp)
                                  │  Line-delimited JSON-RPC + hello authentication
                                  ▼
                       Android PhoneBridge (abstract Unix socket, falls back to 127.0.0.1 TCP on failure)
```

- The plugin reads `bridge.json` (default `/var/lib/dsh-app/phone/bridge.json`) to obtain the PhoneBridge's socket name, TCP port, and token. It automatically reconnects after file rotation.
- Each external MCP session maps to a phone-side caller `<clientName>@<SourceIP>`, injecting `dsh-go/phone-caller` metadata during calls. The confirmation popups and "being controlled" indicators on the phone display this name.
- When a session times out due to idleness, the client disconnects, or sends `notifications/cancelled`, the plugin sends `dsh-go/phone-run-end` to the phone, releasing phone control and generating a new runId for the next call.
- For long-running tool calls (e.g., `handoff`, waiting for phone confirmation), the plugin switches to SSE responses and sends periodic heartbeats to avoid client timeouts.

## Security Model

Requests are checked in the following order; failure of any item results in rejection:

| Check | On Failure |
| --- | --- |
| Path equals `endpointPath` | 404 |
| `Origin` header is absent, or its host is `localhost`, within `allowedCidrs`, or matches the request's `Host` (prevents DNS rebinding) | 403 |
| Source IP is within `allowedCidrs` | 403 |
| `DSH_PHONE_MCP_TOKEN` is configured in the credential store | 503 (rejects all requests if key is not configured) |
| `Authorization: Bearer <token>` matches the credential (constant-time comparison) | 401 |
| Tool is within the scope allowed by `tools` policy | Tool does not appear in `tools/list`; invocation returns an error |

- Keys are stored only in the DSH credential store. The `auth.token` field in the config file accepts only empty values; filling in plaintext is rejected.
- Changes to credentials take effect immediately without reloading the plugin.
- The existing per-action confirmation mechanism on the phone side is unaffected.

## Installation and Configuration

1. Install this plugin in DSH.
2. Write `DSH_PHONE_MCP_TOKEN` in the DSH credentials service (recommend using a random string of at least 32 bytes).
3. Execute `/phone-mcp` in a DSH session to view running status and available addresses; execute `/phone-mcp config` to get the client configuration snippet.

### Configuration Options

| Field | Default Value | Effect Method | Description |
| --- | --- | --- | --- |
| `enabled` | `true` | Immediate | Toggle HTTP listening |
| `bindHost` | `0.0.0.0` | Reload | Can be changed to `127.0.0.1` if accessing only via `adb forward` |
| `port` | `3847` | Reload | Listening port |
| `endpointPath` | `/mcp` | Reload | MCP path |
| `auth.credentialRef` | `DSH_PHONE_MCP_TOKEN` | — | Fixed value |
| `allowedCidrs` | Loopback + Tailscale only (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`), tightened in this patch | Immediate | Rejects all if left empty |
| `tools.*` | See table below | Immediate | Sends `notifications/tools/list_changed` to connected clients upon change |
| `session.idleTimeoutSec` | `300` | Immediate | How long to wait before releasing phone control (30–3600) |
| `session.maxSessions` | `4` | Immediate | Max concurrent sessions (1–16); kicks the least active session with no ongoing calls when full; returns 503 if all are in use |
| `session.heartbeatIntervalSec` | `15` | Immediate | SSE heartbeat interval (5–120) |
| `bridgeConfigPath` | `/var/lib/dsh-app/phone/bridge.json` | Reload | Default works for both PRoot and Direct modes |

### Tool Policy

| Switch | Default | Included Tools |
| --- | --- | --- |
| `screen` | On | `screen` `collect` `tap` `type` `scroll` `key` `tap_xy` `handoff` |
| `apps` | On | `apps` `open` `intent` |
| `notify` | On | `notify` |
| `clipboard` | Off (tightened in this patch) | `clipboard` |
| `calendar` | Off (tightened in this patch) | `calendar_list` |
| `chat` | Off (tightened in this patch) | `ask_dsh` (built-in to plugin, see below) |
| `androidShell` | Off | `android_shell` |
| `diagnostics` | Off | `diagnostics` |
| `allowUnknownTools` | Off | Tools added to the phone side in the future that are not yet included in this plugin |
| `disabledTools` | `[]` | Disable specific tools by name, takes precedence over the above switches |

## Client Configuration

Generic format (this is what `/phone-mcp config` outputs, with the address filled according to the current network):

```json
{
  "mcpServers": {
    "dsh-phone": {
      "type": "streamable-http",
      "url": "http://<PhoneIP>:3847/mcp",
      "headers": { "Authorization": "Bearer <YOUR_DSH_PHONE_MCP_TOKEN>" }
    }
  }
}
```

opencode (`opencode.json`):

```json
{
  "mcp": {
    "dsh-phone": {
      "type": "remote",
      "url": "http://<PhoneIP>:3847/mcp",
      "headers": { "Authorization": "Bearer {env:DSH_PHONE_MCP_TOKEN}" }
    }
  }
}
```

When connected via USB, you can first execute `adb forward tcp:3847 tcp:3847`, then use `http://127.0.0.1:3847/mcp`.

## Development

```sh
npm test
```

- Tests use the Node built-in test framework; `test/helpers/mock-phone-bridge.mjs` simulates the Android PhoneBridge.
- `test/loader.mjs` prioritizes resolving `@deepseek-ai/schemastery` and `@deepseek-ai/dsh-credentials` from the locally installed `dsh`; if not found, it uses simplified implementations in `test/stubs/`. The path can be specified using the environment variable `DSH_NODE_MODULES`.

## Chatting with dsh on the Phone (`ask_dsh`)

Since the plugin runs within the phone's dsh engine process, in addition to proxying phone control tools, it can directly invoke dsh's own session service to open a real conversation channel:

```
External agent ──ask_dsh(message)──▶ Plugin ──sessionController.prompt()──▶ dsh on the phone
                                   ◀──wait() to get the assistant record for this turn──────┘
```

- **Input**: `message` (required), `session` (optional, dsh session id), `timeout_sec` (optional)
- **Return**: The text generated by the assistant in this turn, with the first line being `[Session ID]`; if waiting times out, it notes "The following is the partial response generated so far"
- **Does not use the phone control path**: Does not click the screen, does not show confirmation popups, and does not occupy the phone task lease
- **Session Policy**: If `session` is not provided, it uses the plugin's dedicated session (auto-created and reused on first use), leaving your current chat untouched; specify a session by filling in `chat.sessionId` in the config
- **Dependency**: The host dsh must provide `sessionController` (`prompt` / `wait` / `create`). If unavailable, `ask_dsh` will not appear in the tool list, and `/phone-mcp` will indicate the reason
- **Cancelable**: When the client sends `notifications/cancelled` or disconnects, it aborts the wait and calls `sessionController.cancel` if supported

| Field | Default Value | Description |
| --- | --- | --- |
| `chat.sessionId` | Empty | dsh session id for fixed conversations; leave empty to use plugin-created session |
| `chat.timeoutSec` | `300` | Max wait time per call (30–3600 seconds) |
| `chat.allowNewSession` | `true` | If disabled, `chat.sessionId` must be filled |

## Known Limitations

- The `submit` action of the `type` tool may not work reliably on dsh-Go input fields (Enter to send might not receive system confirmation). To send a message, click the send control again; this channel is not for conversation, use `ask_dsh` for that.
- When the phone screen is off/locked, dsh-Go aborts phone control tasks; `ask_dsh` is not subject to this limitation but still requires the phone to be powered on and the engine to be running.

## Compatibility

Two adaptations for the DSH 0.2.2 series (since 0.1.1):

1. **`apply` must resolve to void.** Cordis validates the return value of plugin callbacks as an effect: returning an object throws `TypeError: Invalid effect` (only functions, thenables, and iterators are valid). Therefore, `apply` only forwards; actual initialization happens in `start()`, called by tests and debugging.
2. **`ctx.credentials.resolve()` returns `{ value, source } | undefined`**, not a string. `lib/credentials.js` accepts both forms to avoid misjudging a configured key as unconfigured (which would cause the gateway to continuously return 503).

## License

MIT
