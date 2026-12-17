# Workspaces

<p class="text-sm text-muted-foreground">Requires a Fide account.</p>

New accounts start with a personal workspace. When you return to `fide.work` while signed in, Fide opens the workspace you last used on this device (or your personal workspace if that one is no longer available).

## Switch, create, or join a workspace

- **Switch workspaces:** Open the workspace menu at the bottom of the sidebar—or at the top of **Settings → Environments**, **Details**, **Members**, or **Hosting**.
- **Create or join:** Choose **New workspace…** in the workspace menu to start a new one or join by pasting an invite link.
- **Open in separate tabs:** Workspace URLs put the workspace slug first (such as `/acme/settings/workspace`), so different browser tabs can stay on different workspaces without overwriting each other.

## Workspace details and settings

- **Name, icon, and URL:** Owners update these in **Settings → Details**. Renaming keeps the existing URL; changing the URL breaks old links while keeping the permanent workspace ID.
- **Hosting and pause defaults:** Owners configure sandbox hosting providers and default auto-pause times in **Settings → Hosting**.
- **Account & Labs:** Your name, primary email, and linked sign-in methods live under **Settings → Account**. Changes in **Settings → Labs** follow your Fide account across devices and workspaces (environment settings apply when each environment connects, if supported and permitted).

## Account and sign-in methods

Sign in to Fide with a 6-digit email code, GitHub, Google, or Apple—no password is required. Your workspaces, environments, and settings stay on one Fide account across sign-in methods and devices.

- **Same verified email:** Signing in with GitHub, Google, or Apple using the same verified email address as your Fide account links automatically to that account.
- **Different emails (e.g., personal + work):** Sign in with your existing method, open **Settings → Account → Sign-in methods**, and click **Link** next to GitHub, Google, or Apple.
- **Manage methods and primary email:** Unlink extra social providers anytime under **Settings → Account → Sign-in methods** (Fide keeps at least one usable method on your account; email codes stay enabled on your primary address). Changing your primary email requires verifying a code sent to your current address and then your new address.
- **No account required for direct use:** Local desktop/server use, SSH, Tailscale, and direct pairing work without signing in—see [Remote access](./remote-access.md#pair-over-a-lan-or-private-network).

## Invite and manage members

Open **Settings → Members** to manage who belongs to the workspace:

- **Email invitations:** Owners and Admins invite people by email. Invitees always join as Members. Each invitation is single-use, expires after 7 days, and requires verifying control of the invited email address. Joining grants access to every current and future **Shared** environment in the workspace (not **Personal** environments or owner controls).
- **Joining with a different email:** If you're invited at a work email while signed into a personal Fide account, open the invitation link and enter the one-time verification code sent to the invited address. You join under your existing Fide account without changing your primary sign-in email.
- **Resend or cancel invitations:** Owners and Admins can resend or cancel pending invitations under **Settings → Members**. If an inviter leaves or is demoted to Member, their outstanding invitations are cancelled automatically.
- **Admins:** Owners can promote a Member to **Admin** (and demote them back) under **Settings → Members**. Admins can invite people and remove Members, but only Owners can remove Admins or Owners, change roles, edit workspace settings, manage hosting, or create and delete sandboxes.
- **Removing or leaving:** Members can leave at any time, and every workspace keeps at least one owner. Removing a member (or leaving) immediately revokes workspace access, pending invitations, and workspace CLI grants, and disconnects reachable **Shared** sandboxes (interrupting active runs they started). Offline sandboxes and **Shared** Fide Connect hosts expire within 1 hour. Rotate any shared credentials they could reach if needed. To invite a former member back, send a fresh invitation—earlier links cannot be reused.

### Groups

On desktop or the web, open **Settings → Members → Groups** to organize workspace members into reusable groups for sharing workspace apps:

- **Owners and Admins** can create, rename, edit membership on, and delete groups.
- **Members** see only the groups they belong to (read-only) and can share apps they manage with those groups in **Settings → Tools → Apps** (see [Workspace apps, accounts, and connections](./tools.md#workspace-apps-accounts-and-connections)).
- Removing someone from a group—or deleting a group—immediately removes their access to apps shared only with that group on their next MCP call.

## What a workspace shares

> Access is granted per **environment**, not per project or chat. Anyone who can connect to an environment can see its projects, threads, and files. Who can send messages depends on [provider access on shared environments](./environments.md#provider-access-on-shared-environments).

Each cloud sandbox and `fide connect` computer is **Personal** (only its owner can see and connect to it) or **Shared** (every member can). Both start as **Personal**, and the owner can switch at any time under **Sharing & access**; switching back to **Personal** disconnects teammates right away without restarting the environment or touching its threads and files. See [Personal and Shared access](./environments.md#personal-and-shared-access).

- **Members** see and connect to their own environments and the workspace's **Shared** ones, pause or resume the sandboxes they can use, view the workspace's default sandbox pause time in **Settings → Hosting**, and use workspace apps shared with **Everyone** or a group they belong to.
- **Owners** additionally manage workspace details, members, and groups, connect sandbox hosting accounts, create, rename, or delete sandboxes, link computers as **Shared**, and unlink shared Fide Connect machines. They can pause, delete, or forget a member's **Personal** sandbox to manage hosting costs, without connecting to it or seeing its threads and files.

**Settings → Environments** lists the machines and sandboxes in the active workspace (and lets you add, connect, hide, remove, or unlink them). **Settings → Sharing & access** controls how one connected server accepts inbound connections—pairing links, authorized clients, network exposure, and tunnels. You can jump straight to it from a connected environment's `⋯` menu.
