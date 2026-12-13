# Updating Fide

Fide clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Environments** handle updates.

## Update everything at once

Click the **Update** button at the bottom of the sidebar to update outdated providers and behind servers in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline or manual-only) and how many active threads will pause/resume.

## Switch between Stable and Nightly

Change **Settings → About → Update track** to switch connected machines together.

- Moving a background service to an older Stable release requires running `fide update --channel stable --allow-downgrade` on that host.
- A switch is blocked if the machine's database has schema changes the target track doesn't support yet.
- The desktop app receives updates from the **Nightly** track until the first Stable desktop release ships.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Fide starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## Update a connected server manually

| Situation                          | Action                                                                                                                      |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Cloud sandbox / background service | Click **Update server** in **Settings → Environments**.                                                                     |
| Installed `fide` CLI               | Run `fide update` (or `fide update <version>`) on the host, then `fide service restart` if you declined the restart prompt. |

The installer defaults to Nightly. Run `fide update` to get the newest build on your current track from [Fide releases](https://github.com/fide/fide/releases). Stable becomes available after the first stable release.

## Update providers

Open **Settings → Providers** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the Fide home directory.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.
