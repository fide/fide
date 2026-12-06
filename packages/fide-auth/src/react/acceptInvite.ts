import { type FideWorkspaceRef, fideErrorMessage } from "../api";

export type InviteResult =
  | { readonly ok: true; readonly workspace: FideWorkspaceRef }
  | { readonly ok: false; readonly message: string };

/** Joins the invite's workspace so the host app can navigate to it. */
export async function acceptInvite(
  token: string,
  accept: (args: { token: string }) => Promise<FideWorkspaceRef>,
): Promise<InviteResult> {
  try {
    const workspace = await accept({ token });
    return { ok: true, workspace };
  } catch (cause) {
    return {
      ok: false,
      message: fideErrorMessage(cause, "Check your connection and open the link again."),
    };
  }
}
