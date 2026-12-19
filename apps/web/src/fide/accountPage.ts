import type { T3Page } from "./T3Account";

export type AddWorkspacePage = "create" | "join";
export type ManagementEntry = "account" | AddWorkspacePage | T3Page;
export type AccountPage = ManagementEntry | "details" | "members" | "tools";

// Reset drafts when their owning account or workspace changes, independently of the other account.
export function accountPageScope(
  page: AccountPage,
  fideSession: string | null,
  workspace: string | undefined,
  t3User: string | null | undefined,
) {
  switch (page) {
    case "details":
    case "members":
    case "tools":
      return { fide: true, key: JSON.stringify([page, fideSession, workspace]) };
    case "account":
    case "create":
    case "join":
      return { fide: true, key: JSON.stringify([page, fideSession]) };
    default:
      return { fide: false, key: JSON.stringify([page, t3User]) };
  }
}
