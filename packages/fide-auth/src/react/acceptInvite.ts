import { type FideAcceptInviteResult, type FideWorkspaceRef, fideErrorMessage } from "../api";

export type InviteResult =
  | { readonly ok: true; readonly workspace: FideWorkspaceRef }
  | {
      readonly ok: false;
      readonly kind: "verification_required";
      readonly workspaceName: string;
      readonly invitedEmail: string;
    }
  | { readonly ok: false; readonly kind: "invalid_code"; readonly message: string }
  | { readonly ok: false; readonly kind: "error"; readonly message: string };

/** Joins the invite's workspace so the host app can navigate to it, or reports that email verification is required. */
export async function acceptInvite(
  token: string,
  accept: (args: { token: string; verificationCode?: string }) => Promise<FideAcceptInviteResult>,
  verificationCode?: string,
): Promise<InviteResult> {
  try {
    const result = await accept(
      verificationCode !== undefined ? { token, verificationCode } : { token },
    );
    if (result.status === "accepted") {
      return { ok: true, workspace: { publicId: result.publicId, slug: result.slug } };
    }
    if (result.status === "verification_required") {
      return {
        ok: false,
        kind: "verification_required",
        workspaceName: result.workspaceName,
        invitedEmail: result.invitedEmail,
      };
    }
    return { ok: false, kind: "invalid_code", message: result.message };
  } catch (cause) {
    return {
      ok: false,
      kind: "error",
      message: fideErrorMessage(cause, "Check your connection and open the link again."),
    };
  }
}
