# @fide-work/auth

Sign in with Fide and Fide workspace management (workspaces, members, invite links) for React apps.

- `@fide-work/auth` has no framework code: typed Convex function references (`fideApi`), their types (`FideWorkspace`, `FideMember`, `FideInvite`, ...), `fideErrorMessage`, and invite link helpers.
- `@fide-work/auth/react` has `createFideAuth`, `FideAuthProvider`, the hooks, `FideSignInForm`, and the sign-in and Manage workspace dialogs the provider mounts.

The package is a workspace package exporting TypeScript source directly from `src/`.

## Using it in an app

```tsx
import { createFideAuth, FideAuthProvider, useFideDialogs } from "@fide-work/auth/react";

// Module scope, before the router rewrites the URL: this reads an invite token from the address.
const auth = createFideAuth({
  convexUrl: import.meta.env.VITE_CONVEX_URL,
  authBaseUrl: `${window.location.origin}/api/auth`,
});

export function Root({ children }) {
  return (
    <FideAuthProvider
      auth={auth}
      invites={{
        origin: window.location.origin,
        onAccepted: () => toast.success("Joined workspace"),
        onError: (message) => toast.error("Could not accept invite", message),
      }}
    >
      {children}
    </FideAuthProvider>
  );
}
```

Both options to `createFideAuth` are required absolute URLs, and `invites.origin` must be a bare origin; each throws when missing or malformed. `authBaseUrl` is wherever the host proxies Fide's Better Auth routes. The package owns no toaster; the host reports invite results from the callbacks.

Hosts with routed settings pages can compose `FideAccountSection`, `FideWorkspaceDetails`, and `FideWorkspaceMembers` from `@fide-work/auth/react`. Use `useFideWorkspaceActions` to create or join a workspace and report the change to the host.

`renderOwnerSettings(workspace)` adds rows to the owner's section of the Manage workspace dialog, for settings the host app stores on the workspace. `createWorkspaceNote` adds text to the dialog's "Create a workspace" row, for what switching to the new workspace means in the host app. `workspaceIconPicker` is the dialog the workspace's Icon row opens to pick an icon, emoji, or monogram; the Fide app passes T3 Code's project icon picker. Uploaded images and the icon render with `WorkspaceAvatar` from `@fide-work/ui`. Pass stable values (a module-scope function or constant) so the provider's context does not change on every render.

## Signing out

Sign out with `signOutOfFide(authClient)`, not `authClient.signOut()`. Deleting the session reruns every live query as signed out, and each one fails with `Unauthenticated` in the Convex logs. `signOutOfFide` first sets a flag, readable with `useFideSigningOut()`, that makes `useFideQuery` (a drop-in for Convex's `useQuery`) skip its subscription. Use `useFideQuery` for host queries that are live while the person can sign out.

## Styling

The dialogs use the shared `@fide-work/ui` primitives (`Button`, `Dialog`, `Input`, `Label`); see its README for the components and how to update them.

The classes use the shared shadcn theme tokens (`bg-background`, `text-foreground`, `border-input`, `bg-primary`, `text-muted-foreground`, `ring`, ...). The host defines those tokens and must let Tailwind scan the built packages, or the classes are missing from its CSS:

```css
@source "../../../packages/fide-auth/src";
@source "../../../packages/fide-ui/src";
```

The paths are relative to the CSS file.

## Backend contract

`src/api.ts` writes the backend function shapes by hand so the package does not depend on backend internals. Changing a `workspaces`, `members`, or `invites` function means updating `src/api.ts`.

## License

Source code is licensed under the [MIT License](./LICENSE). The Fide name, wordmark, logos, and branding are not covered by the MIT License; see [TRADEMARK.md](./TRADEMARK.md).
