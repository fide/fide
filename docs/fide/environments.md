# Cloud sandboxes

A cloud sandbox runs the Fide server for a Fide workspace. Workspace owners create sandboxes, rename and delete them, change pause defaults, and connect hosting accounts. Who else can see and connect to a sandbox depends on whether it is [Personal or Shared](#personal-and-shared-access).

> Fide works without an account for your own computers. Cloud sandboxes require signing in with your Fide account.

## Create a cloud sandbox

1. First [connect a hosting account](#choose-who-hosts-new-sandboxes) (workspace owners only).
2. Open **Settings → Environments → Add environment** and select **Cloud sandbox**.
3. Choose a host (**Boat**, **Fly.io Sprites**, or **E2B**) and hosting account, then enter a name and pause timeout.
4. Choose who can use it: **Personal** (the default) or **Shared**. See [Personal and Shared access](#personal-and-shared-access).
5. Select **Start sandbox**. Fide provisions the sandbox in your hosting account, starts its server, and connects it for you.

When Fide has nothing connected yet, choosing **Add project** opens **Settings → Environments**, where you can sign in for cloud sandboxes or connect an existing computer running Fide or T3 Code. Switch workspaces from the account menu at the bottom of the Settings sidebar or the workspace menu at the top of **Settings → Environments**.

## Personal and Shared access

Where an environment runs (a cloud sandbox or your own computer through `fide connect`) and who can use it are separate choices. Each environment is either:

- **Personal (default):** Only you can see and connect to it. You can use your own provider sign-ins on it directly. Keep private accounts and personal credentials on a Personal environment.
- **Shared:** Every current and future member of the workspace can see and connect to it. Teammates send messages with a usage-billed provider or suggest messages for you; see [provider access on shared environments](#provider-access-on-shared-environments). Only share an environment with people you trust with its OS user: anyone running unrestricted shell commands can read files and saved credentials on that machine. Use team credentials on Shared environments.

As the environment's owner, you can switch between **Personal** and **Shared** at any time: connect to it, open **Sharing & access** from its `⋯` menu, and choose **Personal** or **Shared**. Switching to **Personal** disconnects teammates right away (and interrupts active runs they started) without restarting the environment or touching its threads and files. Neither switching to **Personal** nor removing a workspace member can recall secrets already copied from the machine—rotate exposed credentials at the issuing service. Only a computer running the Fide server can be **Shared**; any other server you connect stays **Personal**.

Workspace owners also see members' **Personal** sandboxes in **Settings → Environments**, marked with the member's name, so they can pause, delete, or forget them to manage hosting costs. They can't connect to them or see their threads and files, and only the sandbox's owner can resume one.

## Import projects from T3 Code

On **Welcome** or under **Add project → Import existing work**, choose **T3 Code**. In **Settings → Projects**, choose **Import…** first. The option appears when the selected environment has a local T3 Code database and your connection has permission to import. On a remote environment, this reads that environment’s history.

If you used Claude Code, Codex or Pi directly, choose [Agent history](./welcome-page.md#projects-and-conversation-import) instead. After adding a local folder, you may see **Previous threads found**. **Review** limits the import to that folder. **No thanks** leaves it alone. You can still import later.

Search by project name, folder, thread title, group or thread ID. **Select only matches** selects all eligible threads in matching projects and individual matching threads elsewhere. Expand a project to narrow your search within it. Filter by when threads started or were last updated. **Select only matches** replaces the selection in that project, including matches beyond the first page. Clearing the filters keeps your selection. Fide copies project organization and your threads from T3 Code, including history inherited by forks. Messages are always copied. Attachments, plans and task lists, tool history and file changes are included by default, and you can turn any of them off under **What gets copied**.

Imported tool output and diffs are historical records. Fide does not replay commands, restore checkpoints, transfer pending approvals or resume live sessions. Side chats and subagent threads stay behind. Anyone with access to the destination projects can read the imported threads. Your first reply starts a new agent session with the imported thread as context. Files and worktrees stay at their original paths, so edits to the same files are visible in both apps. Removing a shared worktree can leave both apps without its files.

Under **What gets copied**, **Providers and MCP servers** can bring over T3 Code providers, saved API keys and MCP servers. These apply to the whole environment, even if you pick a single project, and you can import them without any threads. Only import settings from a source you trust, because they can run commands. Fide leaves your existing configurations untouched. External vault references are skipped, so set those up yourself. Fide reuses provider CLI logins when both apps use the same account and CLI home.

Imported threads keep their groups. Importing leaves group visibility unchanged. You can change it in **Settings → Labs**. This setting applies to the whole environment.

Large imports from T3 Code run on the selected environment. Progress updates as threads are saved. Choose **Stop** to pause at the next progress update, then **Resume** to continue with the remaining selection. Closing the dialog or losing the connection stops the import. Reopen Import to review what remains. If a selected thread changes, review the updated list before continuing. Successful imports close automatically. If anything needs attention, Fide shows a summary. A missing attachment doesn't block the rest of its thread. Import busy threads after they finish.

**Projects missing folders** lists threads whose project folder or worktree can’t be opened. **Select all** skips them. Choose a destination on the same environment, then select the threads you want and click **Import**. You can use an existing Fide project, add a folder you moved, or create a project using the original name. Adding or creating a project takes effect immediately. Fide remembers the destination after import. This recovers thread history only. It can’t restore the original project files.

Run Import again to bring over new threads, content you skipped before, and changes from T3 Code. Fide updates earlier messages in place. If you rewind a thread in T3 Code, Fide updates the same thread and keeps its links and organization. Reading, renaming or grouping a thread won't stop updates. Once you reply, edit or retry in Fide, imports leave that thread alone.

When a thread changes in both apps, Fide selects the T3 Code version as a separate copy by default. This also applies to older imports where Fide can’t tell whether the source changed. Use **Previously imported** to turn this off or bring back threads you deleted in Fide. **Show counts** totals the items in the selected source threads, including items already in Fide. Imported threads show **Imported from T3 Code** in thread details. For live access to T3 Code, pair the running server using **Remote link** instead.

### Move from T3 Code

- **Scan failed:** Check the environment named at the top of the import dialog. For a database error, verify that the Fide server running there has been updated, then reopen the import. Updating the desktop app alone does not update a remote server. Keep both databases intact.
- **History on another computer:** Imports run on the computer that holds T3 Code’s database and workspace folders. If your T3 Code history lives on another machine (such as a server or another workstation), install the `fide` CLI there, connect it with `fide connect` (or pair it directly), select that environment in Fide, and run the import there. T3 Code does not need to be running.
- **Custom T3 Code home (`T3CODE_HOME` or `--base-dir`):** Automatic detection checks `~/.t3`. If T3 Code stores its data in another folder, open **Settings → Projects → Import…**, select **Choose a T3 Code folder…** (or **Change folder…** inside the picker), and choose that folder or its `userdata` folder. Fide keeps its own home separate and refuses to start inside a T3 Code home.

## Connect, hide, or disconnect environments

For live access between Fide and a stock server or client, use a direct pairing URL or code. Both ends must use the same orchestration protocol version. Update the older end if they disagree. A pairing QR code contains the URL, while an app link opens the app that registered its scheme. Personal links can use either server. Shared links require Fide.

- **One-click connect:** Choose **Connect** on a running sandbox you can use (your own, or a Shared one) to add it to Fide. Fide requests a one-time pairing code and pairs directly—nothing to copy.
- **Synced across your browsers:** Environments you connect are saved to your account per workspace, so they reconnect whenever you return to that workspace in any signed-in browser. Signing out or switching workspaces disconnects them until you come back (manually paired computers stay available).
- **Disconnect everywhere:** Choose **Disconnect on all your devices** or **Remove from all your devices** to clear a saved connection across all your browsers in this workspace without affecting teammates or unlinking the machine from Fide Connect.
- **Hide on one device:** Choose **Hide on this device** in the environment's `⋯` menu (or switch a `fide connect` computer off) to hide it only in this browser. Hidden environments stay listed under **Settings → Environments** with **Show on this device**, and clearing site data shows them again.
- **Remote link:** Add any Fide or T3 Code machine directly under **Settings → Environments → Add environment → Remote link** using a pairing URL or host and code.

## Pause, resume, and server status

Sandboxes pause automatically based on their **Pause after** setting (`1–1,440` minutes, subject to hosting limits) while keeping their filesystem and running processes.

- **When idle (default):** Extends the timer while an agent turn is running or you are actively interacting (sending a prompt, typing in a terminal, or editing files). Idle open tabs and background commands do not keep a sandbox awake, and activity in the last ~30 seconds before pause is best-effort.
- **Force pause:** Enforces a hard time limit even if an agent is still working.
- **Defaults and overrides:** Owners set the workspace default duration and mode under **Settings → Hosting → Defaults** (members can view it there), or override both when creating a sandbox or in its **Details** panel. Mode changes apply immediately; duration changes apply on the next extension, start, or resume.
- **Manual controls & server health:** Anyone who can use a sandbox can **Pause**, **Resume**, or **Refresh status** if state looks uncertain. If a running sandbox's Fide server is not answering, an owner can choose **Start server**, wait up to ~90 seconds, then choose **Check again** (safe even if already running; members can run **Check again** and ask an owner to start it).
- **More actions (`⋯`):** Opens **Sharing & access** (while connected), disconnects on all your devices, or hides on this device. Owners can also **Rename** or **Delete** (permanent).

## Connect your own computer with `fide connect`

1. Install the `fide` CLI (macOS Apple Silicon and Linux ARM64 / x64):

```bash
curl -fsSL https://fide.work/install.sh | sh
```

2. Run `fide connect` on the computer and approve it in your browser. On a headless or SSH host, run `fide connect --headless` and enter the code at `fide.work/connect/device`.
3. On the approval page, pick the workspace (defaults to your current one) and who can access it: **Personal** (the default) or **Shared** (workspace owners only). See [Personal and Shared access](#personal-and-shared-access).
4. In **Settings → Environments**, choose **Add** once. After that, it reconnects automatically in every browser where you're signed in to that workspace.

The installer places files in `~/.fide` and puts `fide` in `~/.local/bin`. Run `fide update` directly on your computer—or click the one-click update button in the Fide sidebar whenever a newer release is available for a connected cloud sandbox or background-service computer.

To switch between **Personal** and **Shared** later, use **Sharing & access** as described in [Personal and Shared access](#personal-and-shared-access); you don't need to link the computer again. Revoke individual sessions under **Settings → Sharing & access → Authorized clients**.

> **Relay encryption:** `fide connect` tunnels through Cloudflare and the Fide relay. Traffic is encrypted in transit but decrypted at Cloudflare, so it is not end-to-end encrypted. For direct connections (for example over Tailscale), use **Add environment → Remote link** or **SSH** in the desktop app instead.

## Provider access on shared environments

Sharing an environment gives teammates access to its projects, threads, and files. It doesn’t let them send messages directly using someone else’s provider sign-in.

- **Environment owner.** Whoever connects a computer through Fide Connect or creates a cloud sandbox owns that environment and can use their own provider sign-in on it.
- **Teammates.** To send messages directly on someone else’s shared environment, teammates need a supported usage-billed credential configured there, such as a provider API key, Amazon Bedrock, or Google Cloud Vertex AI. A per-user sign-in on a Team or Enterprise plan doesn’t count.
- **Suggested messages.** When a teammate opens a thread whose selected provider uses the owner’s sign-in, the composer switches to **Suggest** mode. Suggested messages appear in the thread for the environment owner to **Send** or **Dismiss** (and the teammate can **Withdraw** their own pending suggestion).

These rules don’t change provider sign-in on **Personal** environments or on computers that aren’t shared through Fide Connect. To run turns directly on this environment, switch to a usage-billed provider; to use your own provider sign-in, hand the thread off to your own environment.

For external access, it depends on how the app signs in. Apps that sign in from a browser (A2A or MCP OAuth) follow the rules above: personal provider sign-in works on **Personal** environments, and **Shared** environments need a usage-billed provider. Environment API keys always need a usage-billed provider, on any environment, including **Personal** ones and your own computer. See [Custom clients](./custom-clients.md#provider-requirements) and [A2A server](./a2a.md#provider-requirements).

## Choose who hosts new sandboxes

Only workspace owners can manage hosting. Cloud sandboxes run on hosting accounts your workspace connects; Fide does not host sandboxes itself. Open **Settings → Hosting**, or choose a host in **Add environment → Cloud sandbox** (`Add account…` in the **Account** menu):

- **Boat:** Choose **Add account → Boat** and select **Sign in with Boat** (or **Or paste API key**). If your Boat sign-in expires, choose **Sign in to Boat again** in **Settings → Hosting**. Note that Boat permanently deletes archived sandbox disk data after 14 days of inactivity.
- **E2B:** Choose **Add account → E2B** and create an API key named `Fide` in the E2B project that should pay for the sandboxes.
- **Fly.io Sprites:** Choose **Add account → Fly.io Sprites** and paste a bearer token from your Fly.io Sprites org.

### Manage connected accounts

- **Multiple accounts & defaults:** Connect multiple named hosting accounts and pick any one as the default for new sandboxes. Your connected host bills the account and applies its plan limits; existing sandboxes keep their original account.
- **Rename or rotate keys:** Rename an account in **Settings → Hosting** without re-entering credentials, or replace a rejected key there.
- **Cleanup:** If a connected account is no longer accessible, use **Forget in Fide** on any sandbox whose key was rejected, then delete remaining sandboxes in that host's console to stop charges. Disconnect an account after clearing the sandboxes that use it.
