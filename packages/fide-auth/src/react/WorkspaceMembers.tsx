import { useAction, useMutation } from "convex/react";
import type { GenericId } from "convex/values";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { type FideMember, type FideWorkspace, fideApi, fideErrorMessage } from "../api";
import { useFideAuthContext, useFideSession } from "./context";
import { useFideQuery } from "./signOut";
import { SettingsRow, SettingsSection } from "./layout";
import { Button, Input, Label } from "@fide-work/ui";

function useRun(fallback: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(fideErrorMessage(cause, fallback));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

/**
 * Inline panel for sending a single-use, expiring email invitation to a workspace member.
 * Shown only for workspace owners.
 */
export function InviteMemberForm({
  workspace,
  onClose,
}: {
  readonly workspace: FideWorkspace;
  readonly onClose?: () => void;
}): ReactNode {
  const { inviteOrigin } = useFideAuthContext();
  const sendEmail = useAction(fideApi.invites.sendEmail);

  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (workspace.role !== "owner") return null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    setSentTo(null);
    try {
      await sendEmail({
        workspaceId: workspace.publicId,
        email: trimmed,
        origin: inviteOrigin,
      });
      setSentTo(trimmed);
      setEmail("");
    } catch (cause) {
      setError(fideErrorMessage(cause, "Could not send the invite email. Check your connection."));
    } finally {
      setSending(false);
    }
  }

  return (
    <section
      aria-labelledby="invite-member-heading"
      className="space-y-4 rounded-xl border border-border/60 bg-card/40 px-3 py-4 text-foreground shadow-xs/5 sm:px-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="invite-member-heading" className="text-sm font-medium">
          Invite member
        </h2>
        {onClose ? (
          <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        Joining grants access to every current and future Shared environment in this workspace,
        including files and credentials reachable by unrestricted agents. Personal environments stay
        private.
      </p>

      <form onSubmit={(event) => void handleSubmit(event)} aria-busy={sending} className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="invite-member-email">Email address</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="invite-member-email"
              type="email"
              required
              autoFocus
              placeholder="name@company.com"
              value={email}
              disabled={sending}
              onChange={(event) => setEmail(event.target.value)}
            />
            <Button type="submit" disabled={sending || !email.trim()}>
              {sending ? "Sending…" : "Send invite"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Invitations are single-use, expire after 7 days, and require verifying the recipient
            email.
          </p>
        </div>

        {sentTo ? (
          <p role="status" className="text-xs text-muted-foreground">
            Invite sent to {sentTo}.
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </section>
  );
}

/**
 * Members of the workspace, plus pending email invitations for owners. Leaving or being removed
 * drops the workspace from the workspace list, which moves the account to another workspace.
 */
export function WorkspaceMembers({
  workspace,
  showInviteAction = true,
  renderInviteAction = (props) => (
    <Button type="button" size="sm" variant="outline" {...props}>
      Invite
    </Button>
  ),
}: {
  readonly workspace: FideWorkspace;
  readonly showInviteAction?: boolean;
  readonly renderInviteAction?: (props: {
    "aria-expanded": boolean;
    disabled: boolean;
    onClick: () => void;
  }) => ReactNode;
}): ReactNode {
  const workspaceId = workspace.publicId;
  const email = useFideSession().data?.user.email;
  const members = useFideQuery(fideApi.members.list, { workspaceId });
  const owner = workspace.role === "owner";
  const [inviting, setInviting] = useState(false);
  const [removedMemberName, setRemovedMemberName] = useState<string | null>(null);
  return (
    <>
      {owner && showInviteAction && inviting ? (
        <InviteMemberForm workspace={workspace} onClose={() => setInviting(false)} />
      ) : null}
      <SettingsSection
        title="Members"
        headerAction={
          owner && showInviteAction
            ? renderInviteAction({
                "aria-expanded": inviting,
                disabled: inviting,
                onClick: () => setInviting(true),
              })
            : null
        }
      >
        {removedMemberName ? (
          <p role="status" className="px-4 py-2.5 text-xs text-muted-foreground">
            Removed {removedMemberName}. Reachable Shared sandboxes disconnect right away; offline
            sandboxes and Shared Fide Connect hosts expire within 1 hour. Rotate any shared
            credentials they could access if needed.
          </p>
        ) : null}
        {members === undefined ? (
          <SettingsRow title="Loading members…" />
        ) : (
          members.map((member) => (
            <MemberRow
              key={member.userId}
              workspaceId={workspaceId}
              member={member}
              you={member.email === email}
              owner={owner}
              onRemoved={(name) => setRemovedMemberName(name)}
            />
          ))
        )}
      </SettingsSection>
      {owner ? <Invites workspaceId={workspaceId} members={members ?? []} /> : null}
    </>
  );
}

function MemberRow({
  workspaceId,
  member,
  you,
  owner,
  onRemoved,
}: {
  readonly workspaceId: string;
  readonly member: FideMember;
  readonly you: boolean;
  readonly owner: boolean;
  readonly onRemoved: (name: string) => void;
}): ReactNode {
  const { onWorkspaceLeave } = useFideAuthContext();
  const remove = useMutation(fideApi.members.remove);
  const leave = useMutation(fideApi.members.leave);
  const { busy, error, run } = useRun("Could not update members. Check your connection.");
  const role = member.role === "owner" ? "Owner" : "Member";
  return (
    <SettingsRow
      title={you ? `${member.name} (you)` : member.name}
      description={`${member.email} · ${role}`}
      error={error}
      control={
        you || owner ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                if (you) {
                  await leave({ workspaceId });
                  onWorkspaceLeave?.(workspaceId);
                } else {
                  await remove({ workspaceId, userId: member.userId });
                  onRemoved(member.name);
                }
              })
            }
          >
            {you ? "Leave" : "Remove"}
          </Button>
        ) : null
      }
    />
  );
}

function Invites({
  workspaceId,
  members,
}: {
  readonly workspaceId: string;
  readonly members: readonly FideMember[];
}): ReactNode {
  const invites = useFideQuery(fideApi.invites.list, { workspaceId });
  if (!invites || invites.length === 0) return null;
  return (
    <SettingsSection title="Pending invitations">
      <p className="px-4 py-2 text-xs text-muted-foreground">
        Accepting an invitation grants access to every current and future Shared environment in this
        workspace, including files and credentials reachable by unrestricted agents.
      </p>
      {invites.map((invite) => (
        <InviteRow
          key={invite.id}
          workspaceId={workspaceId}
          inviteId={invite.id}
          email={invite.email}
          token={invite.token}
          description={`Sent ${new Intl.DateTimeFormat().format(invite.createdAt)} by ${
            members.find(({ userId }) => userId === invite.createdByUserId)?.name ??
            "a former member"
          } · Expires ${new Intl.DateTimeFormat().format(invite.expiresAt)}`}
        />
      ))}
    </SettingsSection>
  );
}

function InviteRow({
  workspaceId,
  inviteId,
  email,
  token,
  description,
}: {
  readonly workspaceId: string;
  readonly inviteId: GenericId<"workspaceInvites">;
  readonly email: string;
  readonly token: string;
  readonly description: string;
}): ReactNode {
  const { inviteOrigin } = useFideAuthContext();
  const revoke = useMutation(fideApi.invites.revoke);
  const sendEmail = useAction(fideApi.invites.sendEmail);
  const { busy, error, run } = useRun("Could not update the invitation. Check your connection.");
  const [resent, setResent] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the clipboard feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  async function handleCopyLink() {
    setCopyError(null);
    const url = `${inviteOrigin.replace(/\/+$/, "")}/?fideInvite=${encodeURIComponent(token)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 2000);
    } catch {
      setCopyError("Could not copy the invite link.");
    }
  }

  return (
    <SettingsRow
      title={email}
      description={description}
      error={error ?? copyError}
      control={
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void handleCopyLink()}>
            {copied ? "Copied" : "Copy link"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await sendEmail({ workspaceId, email, origin: inviteOrigin });
                setResent(true);
              })
            }
          >
            {resent ? "Resent" : "Resend"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => revoke({ workspaceId, inviteId }))}
          >
            Cancel
          </Button>
        </div>
      }
    />
  );
}
