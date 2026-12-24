# DSH Phone MCP Gateway Troubleshooting Guide

This guide applies to `dsh-phone-mcp-gateway` (the DSH plugin that exposes Android dsh-Go's phone control capabilities to external agents via MCP Streamable HTTP). The default port is `3847`, the path is `/mcp`, and authentication uses a Bearer token.

---

## I. Identify Which Layer Is Failing

| Symptom | What to Check First |
| --- | --- |
| Request returns 404 directly | Whether the URL path is `/mcp` and the port is `3847` |
| Request returns 403 | Whether the `Origin` header is valid; whether the source IP is within `allowedCidrs` |
| Request returns 401 | Whether `Authorization: Bearer` matches the token in the credential store |
| Request returns 503 | Whether a token is configured; whether the concurrent session limit is full |
| A tool is missing from `tools/list` | Whether the tool is within the policy (`clipboard`/`calendar`/`chat` are off by default) |
| Tool call errors out | Same as above, the tool is not in the policy |
| Client cannot connect or times out | Whether dsh-Go is alive, whether the Tailscale node is online, whether the screen is off/locked |
| Phone does not respond | Whether the accessibility service is still enabled; whether the screen is off/locked |
| Cannot query status | Run `/phone-mcp` in the DSH session to check the running status (this is a DSH command, not an MCP endpoint) |

---

## II. Troubleshooting by Status Code

The security checks run in a fixed order: path → `Origin` → source IP → whether a token is configured → Bearer verification → tool policy. Whichever step is hit returns the corresponding status code, and subsequent checks are not executed.

### 404 Not Found

**Cause**: The request path is incorrect.

**Resolution**:
- Confirm the endpoint is shaped like `http://<host>:3847/mcp`, noting the port `3847` and the path suffix `/mcp`.
- `/phone-mcp` is a status command inside the DSH session, not an MCP endpoint; do not use it as an MCP URL.
- Use `/phone-mcp config` to obtain a client configuration snippet and compare its address directly.

### 401 Unauthorized

**Cause**: `Authorization: Bearer` does not match the token in the credential store.

**Resolution**:
- Confirm the request header is `Authorization: Bearer <token>`, noting there is one space after `Bearer`, and no extra spaces or newlines before or after the token.
- The token exists only in the DSH credential store `DSH_PHONE_MCP_TOKEN`. Verify that the value filled into the client is the one you originally wrote in. If you forget it, generate a new one, write it into the credential store, and update the client to match.
- The `auth.token` in the configuration file only accepts an empty value. Do not write the token into the configuration file in plaintext.

### 403 Forbidden

**Cause**: Two possibilities, distinguished by check order.

1. **`Origin` invalid**: The client sent an `Origin` header that is not accepted. Check whether the client/proxy is injecting `Origin`, and if necessary remove it or change it to an allowed value.
2. **Source IP not in `allowedCidrs`**: This patched version's default `allowedCidrs` only includes the loopback and Tailscale ranges. **Direct connection from the same WiFi LAN will be rejected with 403**. You need to add the corresponding range to `allowedCidrs` yourself, or switch to Tailscale / USB forwarding (see Section III).

### 503 Service Unavailable

**Cause**: Two possibilities.

1. **Token not configured**: `DSH_PHONE_MCP_TOKEN` is missing from the credential store. Configure it in the DSH credential store, then retry.
2. **Concurrent sessions full**: The default maximum concurrent sessions is `4`. If full and all are in use, a 503 is returned. Wait for a session to be released (idle sessions release control after the default `300` second timeout), or reduce concurrency.

---

## III. Cannot Connect to the Phone

### Direct LAN Connection Returns 403

The default `allowedCidrs` only includes loopback + Tailscale ranges. Direct connection from the same WiFi LAN will be rejected with 403. Three options:

- Add the network you are on to `allowedCidrs` (assess the risk yourself);
- Access via Tailscale;
- Use USB: `adb forward tcp:3847 tcp:3847`, then connect to `http://127.0.0.1:3847/mcp`.

### Tailscale Node Offline

Since 0.2.6 this is userspace mode: `tailscaled` runs inside proot and does not occupy an Android VPN slot. The default node name is `voka-phone`.

- Confirm `tailscaled` is running.
- The status directory `/root/.dsh/tailscale/` **must not be deleted**. If deleted, the node must be re-joined to the network.
- The auth key is written into the credential store `DSH_TAILSCALE_AUTHKEY`.
- After joining the network, **Disable key expiry** for this node in the Tailscale admin console, otherwise it will go offline when the key expires.

### Android Kills dsh-Go in the Background

Android may kill the dsh-Go process, taking down both the gateway and the Tailscale node together.

- Set dsh-Go to **unrestricted battery**, **allowed to run in the background**, and **auto-start**.
- After the process is killed, the accessibility service may be reset, so confirm again (see the next item).

### Screen Off / Locked

When the phone screen is off or locked, dsh-Go aborts phone manipulation tasks. Keep the screen on/unlocked, or extend the system screen-off timeout, then try again.

### Accessibility Service Reset

After the process is killed, accessibility may be reset. Go to system settings and confirm dsh-Go's accessibility service is still enabled. If it is not, re-enable it.

---

## IV. Tool Not Visible / Call Fails

- Whether a tool appears in `tools/list` and whether a call succeeds depends on the tool policy.
- Default switches: `screen`, `apps`, `notify` are **on by default**; `clipboard`, `calendar`, `chat` are **off by default**.
- Tools not in the policy **do not appear in `tools/list`**, and calling them directly will **error**. If needed, enable the corresponding tool in the policy.
- The `submit` action of `type` does not always take effect. After entering text, you need to tap the send control once more.

---

## V. Security Self-Check List

- [ ] The token is only stored in the DSH credential store `DSH_PHONE_MCP_TOKEN` and not written in plaintext into any configuration file
- [ ] `auth.token` in the configuration file is empty
- [ ] The token does not appear in chat logs, issues, repositories, logs, or screenshots
- [ ] `allowedCidrs` includes only the networks that are actually needed, and is not opened too broadly for convenience
- [ ] When exposing externally, confirm that `Origin` validation behaves as expected
- [ ] Unneeded tools (`clipboard`/`calendar`/`chat`) remain disabled
- [ ] The Tailscale node has key expiry disabled in the admin console
- [ ] `/root/.dsh/tailscale/` has not been cleaned up

---

## VI. What to Prepare Before Filing an Issue

Please include the following information to help with diagnosis:

1. **Version**: Plugin version, dsh-Go version, Android version.
2. **Status code**: The complete HTTP status code (404 / 401 / 403 / 503).
3. **`/phone-mcp` output**: Sanitized status and address information.
4. **Reproduction steps**: Which client, which address, and which operation triggered it.
5. **Relevant logs**: Error messages from both the client and dsh-Go (also sanitized).

**Do not paste**: tokens, auth keys, real IPs, personal information in node names, or complete configuration file contents.

Before submitting, re-check against the list in Section V.
