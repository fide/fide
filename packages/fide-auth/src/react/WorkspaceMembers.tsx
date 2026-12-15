import { useAction, useMutation } from "convex/react";
import type { GenericId } from "convex/values";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";

import {
  type FideMember,
  type FideWorkspace,
  type FideWorkspaceRole,
  fideApi,
  fideErrorMessage,
} from "../api";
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

type InviteId = GenericId<"workspaceInvites">;

function InviteDetails() {
  return (
    <details className="rounded-xl border border-border/60 bg-muted/30 px-3 py-3 text-sm text-muted-foreground sm:px-4">
      <summary className="cursor-pointer text-foreground marker:text-muted-foreground">
        Members can access all current and future Shared environments.
      </summary>
      <div className="mt-2 space-y-2 pl-4">
        <p>
          This includes files and credentials that unrestricted agents can reach. Personal
          environments stay private.
        </p>
        <p>
          Only someone who verifies the invited email can join. The link works once and expires
          after 7 days.
        </p>
      </div>
    </details>
  );
}

/**
 * Inline panel for sending a single-use, expiring email invitation to a workspace member.
 * Shown only for workspace owners and admins.
 */
export function InviteMemberForm({
  workspace,
  onClose,
  onSent,
}: {
  readonly workspace: FideWorkspace;
  readonly onSent?: (id: InviteId, email: string) => void;
  readonly onClose?: () => void;
}): ReactNode {
  const { inviteOrigin } = useFideAuthContext();
  const sendEmail = useAction(fideApi.invites.sendEmail);

  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (workspace.role === "member") return null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);
    setSentTo(null);
    try {
      const { inviteId } = await sendEmail({
        workspaceId: workspace.publicId,
        email: trimmed,
        origin: inviteOrigin,
      });
      if (onSent) onSent(inviteId, trimmed);
      else setSentTo(trimmed);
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

      <form
        onSubmit={(event) => void handleSubmit(event)}
        aria-busy={sending}
        className="space-y-3"
      >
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
 * Members of the workspace, plus pending email invitations for owners and admins. Leaving or being removed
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
  const canInvite = workspace.role !== "member";
  const [inviting, setInviting] = useState(false);
  const [removedMemberName, setRemovedMemberName] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: InviteId; email: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire the highlight after the latest successful send
  useEffect(() => {
    if (!sent) return;
    const timer = window.setTimeout(() => setSent(null), 3000);
    return () => window.clearTimeout(timer);
  }, [sent]);
  function handleSent(id: InviteId, email: string) {
    setRemovedMemberName(null);
    setSent({ id, email });
  }
  return (
    <>
      <SettingsSection
        title="Members"
        headerAction={
          canInvite && showInviteAction
            ? renderInviteAction({
                "aria-expanded": inviting,
                disabled: inviting,
                onClick: () => {
                  setRemovedMemberName(null);
                  setInviting(true);
                },
              })
            : null
        }
      >
        {removedMemberName ? (
          <details className="px-4 py-2.5 text-sm text-muted-foreground">
            <summary className="cursor-pointer hover:text-foreground">
              Removed {removedMemberName}. Review access
            </summary>
            <p className="mt-2">
              Reachable Shared sandboxes disconnect immediately. Offline sandboxes and Shared Fide
              Connect sessions expire within an hour. Rotate any credentials they could access.
            </p>
          </details>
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
              actorRole={workspace.role}
              onRemoved={(name) => {
                setSent(null);
                setRemovedMemberName(name);
              }}
            />
          ))
        )}
      </SettingsSection>
      <span className="sr-only" role="status">
        {sent
          ? `Invite sent to ${sent.email}.`
          : removedMemberName
            ? `Removed ${removedMemberName}.`
            : null}
      </span>
      {canInvite && showInviteAction && inviting ? (
        <InviteMemberForm
          workspace={workspace}
          onClose={() => setInviting(false)}
          onSent={handleSent}
        />
      ) : null}
      {canInvite ? (
        <Invites
          workspaceId={workspaceId}
          members={members ?? []}
          inviting={inviting && showInviteAction}
          highlightedId={sent?.id}
          onSent={handleSent}
        />
      ) : null}
    </>
  );
}

const ROLE_LABELS: Record<FideWorkspaceRole, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

function MemberRow({
  workspaceId,
  member,
  you,
  actorRole,
  onRemoved,
}: {
  readonly workspaceId: string;
  readonly member: FideMember;
  readonly you: boolean;
  readonly actorRole: FideWorkspaceRole;
  readonly onRemoved: (name: string) => void;
}): ReactNode {
  const { onWorkspaceLeave } = useFideAuthContext();
  const remove = useMutation(fideApi.members.remove);
  const leave = useMutation(fideApi.members.leave);
  const { busy, error, run } = useRun("Could not update members. Check your connection.");
  const setRole = useMutation(fideApi.members.setMemberRole);
  const role = ROLE_LABELS[member.role];
  // Owners remove anyone; admins remove only plain members. Owners' roles never change here.
  const canRemove =
    !you && (actorRole === "owner" || (actorRole === "admin" && member.role === "member"));
  const canChangeRole = !you && actorRole === "owner" && member.role !== "owner";
  return (
    <SettingsRow
      title={you ? `${member.name} (you)` : member.name}
      description={`${member.email} · ${role}`}
      error={error}
      control={
        you || canRemove || canChangeRole ? (
          <div className="flex flex-wrap gap-2">
            {canChangeRole ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    setRole({
                      workspaceId,
                      userId: member.userId,
                      role: member.role === "admin" ? "member" : "admin",
                    }),
                  )
                }
              >
                {member.role === "admin" ? "Demote to Member" : "Promote to Admin"}
              </Button>
            ) : null}
            {you || canRemove ? (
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
            ) : null}
          </div>
        ) : null
      }
    />
  );
}

function Invites({
  workspaceId,
  members,
  inviting,
  highlightedId,
  onSent,
}: {
  readonly inviting: boolean;
  readonly highlightedId: InviteId | undefined;
  readonly onSent: (id: InviteId, email: string) => void;
  readonly workspaceId: string;
  readonly members: readonly FideMember[];
}): ReactNode {
  const invites = useFideQuery(fideApi.invites.list, { workspaceId });
  if (!invites?.length) return inviting ? <InviteDetails /> : null;
  return (
    <>
      <InviteDetails />
      <SettingsSection title="Pending invitations">
        {invites.map((invite) => (
          <InviteRow
            key={invite.id}
            highlighted={invite.id === highlightedId}
            onSent={onSent}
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
    </>
  );
}

function InviteRow({
  workspaceId,
  inviteId,
  email,
  token,
  description,
  highlighted,
  onSent,
}: {
  readonly highlighted: boolean;
  readonly onSent: (id: InviteId, email: string) => void;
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
  const row = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the pending row can be below a long member list
  useEffect(() => {
    if (highlighted) row.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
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
    <div
      ref={row}
      className={`scroll-my-3 first:rounded-t-xl last:rounded-b-xl motion-safe:transition-shadow motion-safe:duration-500 ${highlighted ? "ring-2 ring-inset ring-primary/70" : ""}`}
    >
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
                  const result = await sendEmail({ workspaceId, email, origin: inviteOrigin });
                  onSent(result.inviteId, email);
                })
              }
            >
              Resend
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
    </div>
  );
}
