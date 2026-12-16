import { type FideWorkspace, fideApi } from "@fide-work/auth";
import { useAction } from "convex/react";
import { PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { cloudApi, cloudErrorMessage } from "../convexApi";
import { useSignedInQuery } from "../useSignedInQuery";
import { type GatewayError, gatewayClient } from "./gatewayClient";
import {
  buildMemberOptions,
  classifyGroupMutationError,
  describeDepartedSelections,
  describeMemberCount,
  filterMemberOptions,
  findDepartedSelections,
  gatewayErrorMessage,
  type GroupDraft,
  groupDraftFromGroup,
  type GroupEditBase,
  groupSaveFailureStep,
  groupUpdateRequest,
  mapUserIdsToMemberIds,
  memberLabel,
  type MemberSyncAttempt,
  rebaseAfterConflict,
  resolveMembersAfterSync,
  validateGroupDraft,
} from "./gatewayGroups.logic";
import { gatewayGroupsAtom, refreshGatewayWorkspace, useGatewayQuery } from "./gatewayQueries";
import type { GatewayGroup, GatewayGroupsView } from "./gatewaySchemas";
import {
  buildWebSettingsUrl,
  GatewayErrorState,
  isDesktopAppRuntime,
  ManageInBrowserButton,
} from "./GatewayTabFrame";

const TITLE = "Groups";

/**
 * Workspace groups under Settings → Workspace → Members. Render it only for a signed-in user with
 * an active workspace; the gateway decides who sees which groups and who may change them.
 */
export function GatewayGroupsSection({ workspace }: { readonly workspace: FideWorkspace }) {
  if (isDesktopAppRuntime()) {
    return (
      <SettingsSection title={TITLE}>
        <SettingsRow
          title="Manage groups in your browser"
          description="Workspace groups are managed in the Fide web app."
          control={
            <ManageInBrowserButton url={buildWebSettingsUrl("/settings/members", workspace.slug)} />
          }
        />
      </SettingsSection>
    );
  }
  return <GroupsContent key={workspace.publicId} workspace={workspace} />;
}

function GroupsContent({ workspace }: { readonly workspace: FideWorkspace }) {
  const query = useGatewayQuery(workspace.publicId, gatewayGroupsAtom(workspace.publicId));
  // `group: null` creates a group.
  const [editor, setEditor] = useState<{ readonly group: GatewayGroup | null } | null>(null);
  const openEditor = (group: GatewayGroup | null) => setEditor({ group });
  // The last groups read, so an open editor keeps its draft when a background refresh fails.
  const [lastView, setLastView] = useState<GatewayGroupsView | null>(null);
  if (query.data !== null && query.data !== lastView) setLastView(query.data);
  const view = query.data ?? lastView;

  if (editor === null || view === null) {
    if (query.loading) {
      return (
        <SettingsSection title={TITLE}>
          <SettingsRow title="Loading groups…" />
        </SettingsSection>
      );
    }
    if (query.error !== null) {
      return (
        <GatewayErrorState
          title={TITLE}
          error={query.error}
          onRetry={query.refresh}
          unauthenticatedNoun="workspace groups"
        />
      );
    }
  }
  if (view === null) return null;

  return (
    <>
      <SettingsSection
        title={TITLE}
        description={
          view.canManage
            ? "Share apps with a set of members instead of everyone."
            : "Groups you belong to. Workspace owners and admins manage groups."
        }
        headerAction={
          view.canManage ? (
            <Button type="button" size="sm" variant="outline" onClick={() => openEditor(null)}>
              <PlusIcon />
              New group
            </Button>
          ) : undefined
        }
      >
        {view.groups.length === 0 ? (
          <SettingsRow
            title={view.canManage ? "No groups yet" : "You are not in any groups"}
            description={
              view.canManage
                ? "Create a group, then share apps with it from Settings → Tools → Apps."
                : undefined
            }
          />
        ) : (
          view.groups.map((group) => (
            <SettingsRow
              key={group.id}
              title={group.name}
              description={group.description || undefined}
              control={
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {describeMemberCount(group.memberIds.length)}
                  </span>
                  {view.canManage ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Edit ${group.name}`}
                      onClick={() => openEditor(group)}
                    >
                      Edit
                    </Button>
                  ) : null}
                </div>
              }
            />
          ))
        )}
      </SettingsSection>
      {editor !== null && view.canManage ? (
        <GroupEditorDialog
          key={editor.group?.id ?? "new"}
          workspace={workspace}
          view={view}
          refreshError={query.error}
          group={editor.group}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </>
  );
}

type Phase = "idle" | "syncing" | "saving";

interface SyncBlock {
  readonly userIds: readonly string[];
  readonly message: string | null;
}

function GroupEditorDialog({
  workspace,
  view,
  refreshError,
  group,
  onClose,
}: {
  readonly workspace: FideWorkspace;
  /** The latest groups shown in Settings; may be older than a failed refresh. */
  readonly view: GatewayGroupsView;
  readonly refreshError: GatewayError | null;
  /** Null to create a group. */
  readonly group: GatewayGroup | null;
  readonly onClose: () => void;
}) {
  const workspacePublicId = workspace.publicId;
  const directory = useSignedInQuery(fideApi.members.list, { workspaceId: workspacePublicId });
  const reconcileMembers = useAction(cloudApi.gatewayAuth.reconcileWorkspaceMembers);
  const [initial] = useState(() => groupDraftFromGroup(group, view.members));
  const [draft, setDraft] = useState<GroupDraft>(initial.draft);
  // Only a conflict moves the base forward; background refreshes never change the revision sent.
  const [base, setBase] = useState<GroupEditBase | null>(() =>
    group === null ? null : { group, changes: [] },
  );
  // Read again by this dialog after a sync or a conflict, for member ids and whether the group exists.
  const [freshView, setFreshView] = useState<GatewayGroupsView | null>(null);
  const [departedUserIds, setDepartedUserIds] = useState<readonly string[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [nameConflict, setNameConflict] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncBlock, setSyncBlock] = useState<SyncBlock | null>(null);
  const [filter, setFilter] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const latestView = freshView ?? view;
  const groupGone = group !== null && !latestView.groups.some((entry) => entry.id === group.id);
  const validation = validateGroupDraft(draft);
  const options = buildMemberOptions({
    directory,
    gatewayMembers: latestView.members,
    keptUserIds: [...initial.draft.userIds, ...draft.userIds],
    departedUserIds,
  });
  const shownOptions = filterMemberOptions(options, filter);
  const selected = new Set(draft.userIds);
  const departedSelections = findDepartedSelections(options, draft.userIds);
  const labelByUserId = new Map(options.map((option) => [option.userId, memberLabel(option)]));
  const blockedUserIds = syncBlock?.userIds.filter((userId) => selected.has(userId)) ?? [];
  const busy = phase !== "idle" || deleting;
  const canSave =
    validation.valid &&
    !busy &&
    !groupGone &&
    initial.unresolvedMemberIds.length === 0 &&
    departedSelections.length === 0;

  const updateDraft = (next: Partial<GroupDraft>) => {
    setError(null);
    setDraft((previous) => ({ ...previous, ...next }));
  };

  const toggleMember = (userId: string, checked: boolean) => {
    const userIds = checked
      ? [...draft.userIds, userId]
      : draft.userIds.filter((existing) => existing !== userId);
    updateDraft({ userIds });
  };

  /** Reads groups again; returns the fresh view, or null after reporting why it could not. */
  const readGroupsAgain = async (): Promise<GatewayGroupsView | null> => {
    const fresh = await gatewayClient.listGroups(workspacePublicId);
    if (!fresh.ok) {
      setError(`Could not read groups again. ${gatewayErrorMessage(fresh.error)}`);
      return null;
    }
    setFreshView(fresh.data);
    refreshGatewayWorkspace(workspacePublicId);
    return fresh.data;
  };

  /**
   * After a conflict: reads groups again for fresh member ids and, when editing, moves the base to
   * the group just read and shows what changed next to the kept draft. False when groups could not
   * be read again, so the base stays put.
   */
  const reviewConflict = async (conflictBase: GroupEditBase | null): Promise<boolean> => {
    const fresh = await readGroupsAgain();
    if (fresh === null) return false;
    if (conflictBase === null) return true;
    const next = rebaseAfterConflict(conflictBase, fresh, latestView.members);
    if (next !== null) setBase(next);
    return true;
  };

  const syncMembers = async (userIds: readonly string[]): Promise<MemberSyncAttempt> => {
    const result = await reconcileMembers({
      workspaceId: workspacePublicId,
      userIds: [...userIds],
    }).catch((cause: unknown) =>
      cloudErrorMessage(cause, "Could not add these members to groups."),
    );
    if (typeof result === "string") return { kind: "failed", message: result };
    const fresh = await gatewayClient.listGroups(workspacePublicId);
    if (!fresh.ok) {
      return {
        kind: "refresh_failed",
        result,
        message: `Could not read workspace members again. ${gatewayErrorMessage(fresh.error)}`,
      };
    }
    setFreshView(fresh.data);
    return { kind: "synced", result, members: fresh.data.members };
  };

  const save = async () => {
    if (!validation.valid || !canSave) return;
    setError(null);
    setNameConflict(null);
    setNotice(null);
    setSyncBlock(null);

    let memberIds: readonly string[];
    const mapping = mapUserIdsToMemberIds(draft.userIds, latestView.members);
    if (mapping.missing.length === 0) {
      memberIds = mapping.mapped;
    } else {
      setPhase("syncing");
      const attempt = await syncMembers(mapping.missing);
      const resolution = resolveMembersAfterSync(draft.userIds, mapping.missing, attempt);
      if (resolution.kind === "blocked") {
        if (resolution.departedUserIds.length > 0) {
          setDepartedUserIds((previous) => [
            ...new Set([...previous, ...resolution.departedUserIds]),
          ]);
        }
        if (resolution.userIds.length > 0) {
          setSyncBlock({ userIds: resolution.userIds, message: resolution.message });
        } else if (resolution.message !== null) {
          setError(resolution.message);
        }
        setPhase("idle");
        return;
      }
      memberIds = resolution.memberIds;
    }

    const input = {
      name: validation.name,
      description: validation.description,
      memberIds: [...memberIds],
    };
    setPhase("saving");
    const result =
      base === null
        ? await gatewayClient.createGroup(workspacePublicId, input)
        : await gatewayClient.updateGroup(
            workspacePublicId,
            base.group.id,
            groupUpdateRequest(base, input),
          );

    if (result.ok) {
      refreshGatewayWorkspace(workspacePublicId);
      toastManager.add({
        type: "success",
        title: base === null ? `Created group "${input.name}"` : `Saved group "${input.name}"`,
      });
      onClose();
      return;
    }
    const step = groupSaveFailureStep(result.error, base);
    if (step.kind === "name_taken") {
      setNameConflict(step.message);
    } else if (step.kind === "read_again") {
      setNotice(step.message);
      await reviewConflict(step.conflictBase);
    } else {
      setError(step.message);
    }
    setPhase("idle");
  };

  const confirmDelete = async () => {
    if (base === null || groupGone || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    const result = await gatewayClient.deleteGroup(
      workspacePublicId,
      base.group.id,
      base.group.revision,
    );
    if (result.ok) {
      refreshGatewayWorkspace(workspacePublicId);
      toastManager.add({ type: "success", title: `Deleted group "${base.group.name}"` });
      setDeleting(false);
      setDeleteOpen(false);
      onClose();
      return;
    }
    const failure = classifyGroupMutationError(result.error);
    if (failure.kind === "stale") {
      // Back to the editor with what changed, so it can be reviewed before deleting again.
      if (await reviewConflict(base)) {
        setDeleteOpen(false);
        setNotice("This group changed since you opened it. Review it, then delete again.");
      } else {
        setDeleteError("This group changed since you opened it, and it could not be read again.");
      }
    } else {
      setDeleteError(failure.message);
    }
    setDeleting(false);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save();
  };

  // An empty name only disables saving; a name that is too long or blank says why.
  const nameError =
    nameConflict ?? (!validation.valid && draft.name.length > 0 ? validation.nameError : null);
  const descriptionError = validation.valid ? null : validation.descriptionError;
  const membersError = validation.valid ? null : validation.membersError;

  return (
    <>
      <Dialog
        open
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !busy) onClose();
        }}
      >
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{group === null ? "New group" : "Edit group"}</DialogTitle>
            <DialogDescription>
              Members of a group can use the apps shared with it.
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <form id="gateway-group-form" className="space-y-4" onSubmit={handleSubmit}>
              {groupGone ? (
                <p role="alert" className="text-xs text-destructive">
                  This group was deleted. Close this dialog to see the current groups.
                </p>
              ) : null}
              {initial.unresolvedMemberIds.length > 0 ? (
                <p role="alert" className="text-xs text-destructive">
                  Some members of this group could not be loaded, so it can&apos;t be saved without
                  removing them. Close this dialog and try again.
                </p>
              ) : null}
              {refreshError !== null ? (
                <p role="alert" className="text-xs text-destructive">
                  {`Could not refresh groups. ${gatewayErrorMessage(refreshError)}`}
                </p>
              ) : null}
              {base !== null && base.changes.length > 0 ? (
                // The change list already says the group changed, so it replaces the generic notice.
                <div role="status" className="space-y-1 text-xs text-warning-foreground">
                  <p>Someone else changed this group since you opened it:</p>
                  <ul className="list-disc space-y-0.5 pl-4">
                    {base.changes.map((change) => (
                      <li key={change}>{change}</li>
                    ))}
                  </ul>
                  <p>Saving replaces these changes with yours.</p>
                </div>
              ) : notice !== null ? (
                <p role="status" className="text-xs text-warning-foreground">
                  {notice}
                </p>
              ) : null}
              {error !== null ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="gateway-group-name">Name</Label>
                <Input
                  id="gateway-group-name"
                  size="sm"
                  required
                  autoFocus
                  placeholder="e.g. Engineering"
                  aria-invalid={nameError !== null}
                  aria-describedby={nameError !== null ? "gateway-group-name-error" : undefined}
                  value={draft.name}
                  disabled={busy}
                  onChange={(event) => {
                    setNameConflict(null);
                    updateDraft({ name: event.target.value });
                  }}
                />
                {nameError !== null ? (
                  <p id="gateway-group-name-error" className="text-xs text-destructive">
                    {nameError}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-group-description">Description</Label>
                <Textarea
                  id="gateway-group-description"
                  size="sm"
                  rows={2}
                  aria-invalid={descriptionError !== null}
                  value={draft.description}
                  disabled={busy}
                  onChange={(event) => updateDraft({ description: event.target.value })}
                />
                {descriptionError !== null ? (
                  <p className="text-xs text-destructive">{descriptionError}</p>
                ) : null}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">Members</span>
                  <span className="text-xs text-muted-foreground">
                    {draft.userIds.length} selected
                  </span>
                </div>
                {membersError !== null ? (
                  <p className="text-xs text-destructive">{membersError}</p>
                ) : null}
                {departedSelections.length > 0 ? (
                  <p role="alert" className="text-xs text-destructive">
                    {describeDepartedSelections(departedSelections)}
                  </p>
                ) : null}
                {options.length > 8 ? (
                  <Input
                    size="sm"
                    placeholder="Filter members…"
                    aria-label="Filter members"
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                  />
                ) : null}
                {directory === undefined ? (
                  <p className="text-xs text-muted-foreground">Loading workspace members…</p>
                ) : null}
                <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
                  {shownOptions.map((option) => {
                    const checkboxId = `gateway-group-member-${option.userId}`;
                    const checked = selected.has(option.userId);
                    const detail = option.available
                      ? option.name
                        ? option.email
                        : null
                      : "No longer in this workspace";
                    return (
                      <label
                        key={option.userId}
                        htmlFor={checkboxId}
                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-muted/50"
                      >
                        <Checkbox
                          id={checkboxId}
                          checked={checked}
                          // People who left can be removed, not added.
                          disabled={busy || (!option.available && !checked)}
                          onCheckedChange={(next) => toggleMember(option.userId, next)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">
                            {memberLabel(option)}
                          </span>
                          {detail !== null ? (
                            <span className="block truncate text-xs text-muted-foreground">
                              {detail}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {blockedUserIds.length > 0 ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 px-3 py-2"
                >
                  <p className="min-w-0 flex-1 text-xs text-destructive">
                    {`Could not add ${blockedUserIds
                      .map((userId) => labelByUserId.get(userId) ?? userId)
                      .join(", ")} to groups yet, so nothing was saved.`}
                    {syncBlock?.message ? ` ${syncBlock.message}` : null}
                  </p>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!canSave}
                    onClick={() => void save()}
                  >
                    <RefreshCwIcon className="size-3" aria-hidden />
                    Retry
                  </Button>
                </div>
              ) : null}
            </form>
          </DialogPanel>

          <DialogFooter>
            {group !== null ? (
              <Button
                size="sm"
                variant="ghost-muted"
                className="sm:mr-auto"
                disabled={busy || groupGone}
                onClick={() => {
                  setDeleteError(null);
                  setDeleteOpen(true);
                }}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                Delete group
              </Button>
            ) : null}
            <DialogClose render={<Button size="sm" variant="outline" disabled={busy} />}>
              Cancel
            </DialogClose>
            <Button size="sm" type="submit" form="gateway-group-form" disabled={!canSave}>
              {phase === "syncing"
                ? "Adding members…"
                : phase === "saving"
                  ? "Saving…"
                  : group === null
                    ? "Create group"
                    : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <AlertDialog
        open={deleteOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !deleting) setDeleteOpen(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {base?.group.name ?? group?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Apps shared only with this group stop being available to its members.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError !== null ? (
            <p role="alert" className="px-6 text-xs text-destructive">
              {deleteError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={deleting} />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={deleting || groupGone}
              onClick={() => void confirmDelete()}
            >
              {deleting ? "Deleting…" : "Delete group"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
