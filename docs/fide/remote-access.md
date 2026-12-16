# Remote access

Drive Fide from your browser ([fide.work](https://fide.work)), phone, or desktop while your agents run on a host computer, server, or [cloud sandbox](./environments.md). Self-hosted machines must stay awake and running while you work.

## Fide Connect (recommended)

<p class="text-sm text-muted-foreground">Requires a Fide account.</p>

Fide Connect is the optional managed service on [fide.work](https://fide.work) that links your environments to your other devices without router port-forwarding and hosts workspace **Apps**, **Accounts**, and portable MCP **Connections** ([Tools](./tools.md#workspace-apps-accounts-and-connections)). If you prefer to self-host without an account, local use, SSH, Tailscale, and direct `fide pair` connections all work directly.

- **Desktop host**: Open **Settings → Sharing & access**, sign in, and turn on **Fide Connect** (note: closing the desktop app's last window stops its local server—use the [background service](./background-service.md) for unattended access).
- **CLI / headless host**: Run `fide up` (or `fide connect` / `fide up --connect --lan --yes` for non-interactive scripts) and complete the printed sign-in link on any device. Check status with `fide status [--json]`.
- **Personal or Shared access**: On the approval page, pick the workspace and choose **Personal** (only you) or **Shared** (workspace owners only; every current and future member in that workspace). You can switch between **Personal** and **Shared** anytime under **Sharing & access**—see [Personal and Shared access](./environments.md#personal-and-shared-access). Workspace Fide Connect sessions expire after 1 hour without local renewal, so removed members lose access within at most 1 hour while direct `fide pair` sessions remain independent.
- **Other devices**: Sign in at [fide.work](https://fide.work) and pick the environment. To rename an environment across devices, choose **Rename…** from its menu in **Settings → Environments**, run `fide environment name "Big Box"` on the host, or set `"environmentName"` in `userdata/settings.json`.

### Approve new devices

By default, any device signed into your Fide account can connect. Turn on **Require approval for new devices** in **Settings → Sharing & access** on the host so new devices must present a short code (valid 10 minutes) that you approve from an existing device or via `fide auth connect-device approve <code>`. Revoke devices anytime in **Settings → Sharing & access** or `fide auth connect-device revoke <code>`.

## Pair over a LAN or private network

<p class="text-sm text-muted-foreground">No Fide account required.</p>

Local desktop use, SSH, Tailscale, and direct pairing all work without a Fide account.

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `fide up --lan` (background service) or `fide serve --lan` (foreground), then run `fide pair` to generate a QR code / pairing URL.
- **Hosted web app (`fide.work`)**: Requires an HTTPS endpoint (Fide Connect, cloud sandbox, or Tailscale HTTPS). For plain HTTP on a LAN, open the direct pairing URL in a local browser.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, public URL, SSH, Fide Connect). Fide automatically learns LAN and Tailscale routes when network access is enabled, connects over the fastest working route, and switches back to higher-priority routes when you return home. Reorder or add routes in **Settings → Environments** (**Add route**).

Routes Fide discovers for an environment linked through Fide Connect still sign in through Fide Connect, so they stop working if Fide Connect is unreachable. Choose **Pair directly** on a route while connected to make it independent; the host then lists this device under **Sharing & access**, where you can revoke it anytime.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**.
- **CLI**: Run `fide serve --tailscale-serve` or `fide pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

## Desktop-managed SSH

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). Fide downloads its runtime to `~/.t3/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `fide auth session revoke <id>`.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: Fide lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `FIDE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo fide browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the Fide server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `FIDE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two Fide machines (beta) so agents on one can launch, message, delegate to, and manage threads on the other.

1. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `fide environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking.
2. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

Update both environments first. Older servers may still require **Settings → Labs → Linked environments** before they accept a link.

- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

The thread continues there in a new worktree of the project with the same repository, and the copy here becomes read-only with a way to open it there. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Thread moves require a repository without Git submodules.

If the other machine's branch has commits this one lacks, the move is refused and nothing changes on either side. Repositories with Git LFS files stay on the source machine.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `fide auth --help`.

- **Scoped tokens & editing permissions**: In **Settings → Sharing & access → Create pairing link**, pick a preset (**Read only**, **Standard**, or **Full access**) or customize individual permissions grouped under **Read**, **Write & operate**, and **Administration** (permissions your current session doesn't hold appear disabled). From the CLI, pass `--scope <scope>` (repeatable) to `fide pair`, `fide auth pairing create`, or `fide auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`, `relay:configure`). To change another client's permissions later on a Fide server, expand **Authorized clients** in **Settings → Sharing & access** and click **Edit**—changes apply immediately without re-pairing (you can only grant permissions your own session holds, and you cannot edit your current device's session).
- **Unlink from Fide Connect**: Open **Settings → Environments** and unlink the machine from its menu (or run `fide connect unlink` / `fide connect logout` on CLI hosts). Idle tunnels are automatically cleaned up after 5–10 minutes offline and recreated on reconnect (hosts on older versions offline for 7+ days need an update first).
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts (if a local background service uses the same Fide home, **Open in** still works locally).

## Troubleshooting

See [Fide Connect troubleshooting](./fide-connect-troubleshooting.md) for step-by-step connection diagnostics, and [Outside agents](./outside-agents.md) for MCP connections.
