import { useAction, useMutation, useQuery } from "convex/react";
import type { GenericId } from "convex/values";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  type FideMember,
  type FideWorkspace,
  type FideWorkspaceRole,
  fideApi,
  fideErrorMessage,
} from "./workspaceApi";
import { useFideCloud } from "./useFideCloud";
import { SettingsRow, SettingsSection, WorkspaceAction } from "./WorkspaceLayout";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";

function useInviteOrigin() {
  const { origin } = useFideCloud();
  if (!origin) throw new Error("Invitations require a configured Fide origin.");
  return origin;
}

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
    <details className="py-2 text-sm text-muted-foreground">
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
function InviteMemberForm({
  workspace,
  onSent,
}: {
  readonly workspace: FideWorkspace;
  readonly onSent: (id: InviteId, email: string) => void;
}): ReactNode {
  const inviteOrigin = useInviteOrigin();
  const sendEmail = useAction(fideApi.invites.sendEmail);

  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);

  const [error, setError] = useState<string | null>(null);

  if (workspace.role === "member") return null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);

    try {
      const { inviteId } = await sendEmail({
        workspaceId: workspace.publicId,
        email: trimmed,
        origin: inviteOrigin,
      });
      onSent(inviteId, trimmed);
      setEmail("");
    } catch (cause) {
      setError(fideErrorMessage(cause, "Could not send the invite email. Check your connection."));
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="invite-member-heading" className="space-y-4 py-5">
      <div className="flex items-center justify-between gap-3">
        <h2 id="invite-member-heading" className="text-sm font-medium">
          Invite member
        </h2>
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
export function WorkspaceMembers({ workspace }: { readonly workspace: FideWorkspace }) {
  const workspaceId = workspace.publicId;
  const email = useFideCloud().session.user?.email;
  const members = useQuery(fideApi.members.list, { workspaceId });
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
    setInviting(false);
    setSent({ id, email });
  }
  return (
    <>
      <SettingsSection
        title="Members"
        headerAction={
          canInvite ? (
            <WorkspaceAction
              type="button"
              aria-expanded={inviting}
              onClick={() => {
                setRemovedMemberName(null);
                setInviting(!inviting);
              }}
            >
              {inviting ? "Cancel" : "Invite member"}
            </WorkspaceAction>
          ) : null
        }
      >
        {canInvite && inviting ? (
          <InviteMemberForm workspace={workspace} onSent={handleSent} />
        ) : null}
        {removedMemberName ? (
          <details className="px-4 py-2.5 text-sm text-muted-foreground">
            <summary className="cursor-pointer hover:text-foreground">
              {`Removed ${removedMemberName}. Review access`}
            </summary>
            <p className="mt-2">
              Existing sessions may remain active for up to an hour. Rotate any credentials the
              former member could access.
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
      {canInvite ? (
        <Invites
          workspaceId={workspaceId}
          members={members ?? []}
          inviting={inviting}
          highlightedId={sent?.id}
          onSent={handleSent}
        />
      ) : null}
    </>
  );
}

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
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation(fideApi.members.remove);
  const leave = useMutation(fideApi.members.leave);
  const { busy, error, run } = useRun("Could not update members. Check your connection.");
  const setRole = useMutation(fideApi.members.setMemberRole);
  const role = member.role === "owner" ? "Owner" : member.role === "admin" ? "Admin" : "Member";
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
          <div className="flex flex-wrap justify-end gap-4">
            {canChangeRole && !confirming ? (
              <WorkspaceAction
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
              </WorkspaceAction>
            ) : null}
            {confirming ? (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
                {"Cancel"}
              </Button>
            ) : null}
            {you || canRemove ? (
              <WorkspaceAction
                disabled={busy}
                onClick={() => {
                  if (!confirming) {
                    setConfirming(true);
                    return;
                  }
                  void run(async () => {
                    if (you) {
                      await leave({ workspaceId });
                    } else {
                      await remove({ workspaceId, userId: member.userId });
                      onRemoved(member.name);
                    }
                  });
                }}
              >
                {confirming
                  ? you
                    ? "Confirm leave"
                    : "Confirm removal"
                  : you
                    ? "Leave"
                    : "Remove"}
              </WorkspaceAction>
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
  const invites = useQuery(fideApi.invites.list, { workspaceId });
  if (!invites?.length) return inviting ? <InviteDetails /> : null;
  return (
    <>
      <InviteDetails />
      <SettingsSection title="Pending invitations">
        {invites.map((invite) => {
          const inviter =
            members.find(({ userId }) => userId === invite.createdByUserId)?.name ??
            "a former member";
          const sentDate = new Intl.DateTimeFormat().format(invite.createdAt);
          const expiryDate = new Intl.DateTimeFormat().format(invite.expiresAt);
          return (
            <InviteRow
              key={invite.id}
              highlighted={invite.id === highlightedId}
              onSent={onSent}
              workspaceId={workspaceId}
              inviteId={invite.id}
              email={invite.email}
              token={invite.token}
              description={`Sent ${sentDate} by ${inviter} · Expires ${expiryDate}`}
            />
          );
        })}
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
  const inviteOrigin = useInviteOrigin();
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
          <div className="flex flex-wrap justify-end gap-4">
            <WorkspaceAction disabled={busy} onClick={() => void handleCopyLink()}>
              {copied ? "Copied" : "Copy link"}
            </WorkspaceAction>
            <WorkspaceAction
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await sendEmail({ workspaceId, email, origin: inviteOrigin });
                  onSent(result.inviteId, email);
                })
              }
            >
              Resend
            </WorkspaceAction>
            <WorkspaceAction
              disabled={busy}
              onClick={() => void run(() => revoke({ workspaceId, inviteId }))}
            >
              Cancel
            </WorkspaceAction>
          </div>
        }
      />
    </div>
  );
}
