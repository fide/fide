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
- **Account & Labs:** Your own name and email live under **Settings → Account**. Changes in **Settings → Labs** follow your Fide account across devices and workspaces (environment settings apply when each environment connects, if supported and permitted).

## Invite and manage members

Open **Settings → Members** to manage who belongs to the workspace:

- **Email or reusable link:** Owners can remove members, send an email invite, or copy a reusable invite link. Anyone with an invite link who signs in can join as a member, so share links only with people you trust.
- **Joining via link:** Opening an invite link while signed out prompts you to sign in, then joins and opens the workspace.
- **Revoking links:** Revoking a link stops future joins; people who already joined stay.
- **Leaving a workspace:** Members can leave at any time, and every workspace keeps at least one owner. After leaving or being removed, Fide switches to another workspace you belong to (or runs without one if it was your last).

## What a workspace shares

> Access is granted per **environment**, not per project or chat. Anyone who can connect to an environment can see its projects, threads, and files. Who can send messages depends on [provider access on shared environments](./environments.md#provider-access-on-shared-environments).

Each cloud sandbox and `fide connect` computer is **Personal** (only its owner can see and connect to it) or **Shared** (every member can). Both start as **Personal**, and the owner can switch at any time under **Sharing & access**; switching back to **Personal** disconnects teammates right away without restarting the environment or touching its threads and files. See [Personal and Shared access](./environments.md#personal-and-shared-access).

- **Members** see and connect to their own environments and the workspace's **Shared** ones, pause or resume the sandboxes they can use, and view the workspace's default sandbox pause time in **Settings → Hosting**.
- **Owners** additionally manage workspace details and members, connect sandbox hosting accounts, create, rename, or delete sandboxes, link computers as **Shared**, and unlink shared Fide Connect machines. They can pause, delete, or forget a member's **Personal** sandbox to manage hosting costs, without connecting to it or seeing its threads and files.

**Settings → Environments** lists the machines and sandboxes in the active workspace (and lets you add, connect, hide, remove, or unlink them). **Settings → Sharing & access** controls how one connected server accepts inbound connections—pairing links, authorized clients, network exposure, and tunnels. You can jump straight to it from a connected environment's `⋯` menu.
