# Custom frontends on desktop

Use a different frontend to try UI changes in a compatible Fide desktop build. Switching reloads the window and keeps your existing environments, preferences, and running agents. Save any unsent work before switching.

> **Only load code you trust.** A custom frontend runs with your desktop permissions. It can read conversations, access connected environments, and run commands. Trusting a live development server also means trusting later changes to the code it serves. See [Fide’s terms](https://fide.work/terms).

## Choose a frontend

In Fide Desktop, open **View → Use Custom Frontend…**. Enter the development server URL or choose the folder that contains the built `index.html`. Select **Trust and Use** if you trust the source. Fide remembers the choice on this device.

- **Live edits.** Run `vp run dev:web` from a compatible Fide checkout and use the **Local** URL it prints. You don’t need to start a separate backend. The URL option requires the desktop frontend plugin included in the Fide checkout.
- **Built files.** Follow the [development guide](https://github.com/fide/fide/blob/main/docs/operations/00_development.md) to install dependencies, then run `vp build` from `apps/web`. Choose `apps/web/dist`. Use `vp build --watch` if you want Fide to reload when you rebuild.

Start from the same Fide revision as your desktop build when possible. Keep desktop hash routing and use asset paths that resolve within the build. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset so the desktop app supplies the server address.

## What stays with the desktop app

Changing the frontend does not replace the desktop app, its bundled server, or any connected server. A newer frontend may expect desktop or server features that aren’t available in an older build.

Use [Fide on the web](https://fide.work) for Fide account sign-in and cloud workspaces. Loading a custom frontend does not enable those features in the desktop app.

If you want to try Fide with an existing T3 Code server, you can [pair it directly from the Fide web app](./environments.md#connect-hide-or-disconnect-environments). You don’t need to switch your desktop frontend.

## Connect over Tailscale or a LAN

On the other environment, run `vp run dev:web --share` for Tailscale and use the HTTPS address it prints. On a trusted LAN, run `vp dev --host <LAN-IP>` from `apps/web` and use the **Network** address. Prefer HTTPS or Tailscale.

Paste the development server’s root URL. Compare the fingerprint Fide shows with the one in the development server’s terminal before approving it. If the fingerprints differ, cancel.

## Switch back

Choose **View → Restore Bundled Frontend** to clear your saved choice. The desktop menu still works if the custom frontend is blank or stuck. You can also use **Use bundled frontend** on the load error or crash screen.
