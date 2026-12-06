import { useAction, useMutation } from "convex/react";
import { type FormEvent, type ReactNode, useState } from "react";

import { type FideMember, type FideWorkspace, fideApi, fideErrorMessage } from "../api";
import { inviteLink } from "../inviteLink";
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
 * Inline panel for inviting a workspace member by email (via Resend) or copying a shareable link.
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
  const createLink = useMutation(fideApi.invites.create);

  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (workspace.role !== "owner") return null;

  const busy = sending || copying;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || busy) return;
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

  async function handleCopyLink() {
    if (busy) return;
    setCopying(true);
    setCopied(false);
    setError(null);
    try {
      const { token } = await createLink({ workspaceId: workspace.publicId });
      await navigator.clipboard.writeText(inviteLink(inviteOrigin, token));
      setCopied(true);
    } catch (cause) {
      setError(fideErrorMessage(cause, "Could not create an invite link. Check your connection."));
    } finally {
      setCopying(false);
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
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        ) : null}
      </div>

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
              disabled={busy}
              onChange={(event) => setEmail(event.target.value)}
            />
            <Button type="submit" disabled={busy || !email.trim()}>
              {sending ? "Sending…" : "Send invite"}
            </Button>
          </div>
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

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
        <p className="text-xs text-muted-foreground">
          Or share a reusable invite link with someone directly.
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void handleCopyLink()}
        >
          {copying ? "Creating…" : copied ? "Link copied" : "Copy invite link"}
        </Button>
      </div>
    </section>
  );
}

/**
 * Members of the workspace, plus active invite links for owners. Leaving or being removed drops
 * the workspace from the workspace list, which moves the account to another workspace.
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
}: {
  readonly workspaceId: string;
  readonly member: FideMember;
  readonly you: boolean;
  readonly owner: boolean;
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
    <SettingsSection title="Invite links">
      {invites.map((invite) => (
        <InviteRow
          key={invite.token}
          workspaceId={workspaceId}
          token={invite.token}
          email={invite.email}
          description={`Created ${new Date(invite.createdAt).toLocaleDateString()} by ${
            members.find(({ userId }) => userId === invite.createdByUserId)?.name ??
            "a former member"
          }`}
        />
      ))}
    </SettingsSection>
  );
}

function InviteRow({
  workspaceId,
  token,
  email,
  description,
}: {
  readonly workspaceId: string;
  readonly token: string;
  readonly email?: string | undefined;
  readonly description: string;
}): ReactNode {
  const { inviteOrigin } = useFideAuthContext();
  const revoke = useMutation(fideApi.invites.revoke);
  const { busy, error, run } = useRun("Could not update the invite link. Check your connection.");
  const [copied, setCopied] = useState(false);
  return (
    <SettingsRow
      title={email ?? `Link …${token.slice(-6)}`}
      description={description}
      error={error}
      control={
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await navigator.clipboard.writeText(inviteLink(inviteOrigin, token));
                setCopied(true);
              })
            }
          >
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void run(() => revoke({ workspaceId, token }))}
          >
            Revoke
          </Button>
        </div>
      }
    />
  );
}
