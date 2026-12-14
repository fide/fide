import { useAction, useMutation } from "convex/react";
import type { GenericId } from "convex/values";
import { type ChangeEvent, type FormEvent, type ReactNode, useRef, useState } from "react";

import { type FideAcceptInviteResult, type FideWorkspace, fideApi, fideErrorMessage } from "../api";
import { reportWorkspaceChange, useFideAuthContext } from "./context";
import { SettingsRow, SettingsSection } from "./layout";
import { Button, Input, WorkspaceAvatar } from "@fide-work/ui";

export function useFideWorkspaceActions() {
  const create = useMutation(fideApi.workspaces.create);
  const accept = useMutation(fideApi.invites.accept);
  const requestVerification = useAction(fideApi.invites.requestVerification);
  const { createWorkspaceNote, onWorkspaceChange } = useFideAuthContext();
  return {
    createWorkspace: (name: string) =>
      reportWorkspaceChange(() => create({ name }), onWorkspaceChange),
    joinWorkspace: async (
      token: string,
      verificationCode?: string,
    ): Promise<FideAcceptInviteResult> => {
      const result = await accept(
        verificationCode !== undefined ? { token, verificationCode } : { token },
      );
      if (result.status === "accepted") {
        onWorkspaceChange?.({ publicId: result.publicId, slug: result.slug });
      }
      return result;
    },
    requestInviteVerification: (token: string) => requestVerification({ token }),
    createWorkspaceNote,
  };
}

export function FideWorkspaceDetails({
  workspace,
}: {
  readonly workspace: FideWorkspace;
}): ReactNode {
  const { onWorkspaceChange } = useFideAuthContext();
  const rename = useMutation(fideApi.workspaces.rename);
  const updateSlug = useMutation(fideApi.workspaces.updateSlug);
  if (workspace.role !== "owner") {
    return (
      <SettingsSection title={workspace.name}>
        <SettingsRow
          title="Workspace settings"
          description="Only a workspace owner can change its settings."
        />
      </SettingsSection>
    );
  }
  const workspaceId = workspace.publicId;
  return (
    <SettingsSection title={workspace.name}>
      <WorkspaceIconRow workspace={workspace} />
      <FieldRow
        key={`name:${workspace.name}`}
        title="Name"
        label="Workspace name"
        initialValue={workspace.name}
        onSubmit={(name) => rename({ workspaceId, name })}
      />
      <FieldRow
        key={`slug:${workspace.slug}`}
        title="URL"
        description="Used in fide.work links. Changing it makes links using the old URL stop working."
        label="Workspace URL"
        initialValue={workspace.slug}
        maxLength={40}
        onSubmit={(slug) =>
          reportWorkspaceChange(() => updateSlug({ workspaceId, slug }), onWorkspaceChange)
        }
      />
    </SettingsSection>
  );
}

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const ACCEPT_IMAGES = [...ALLOWED_IMAGE_TYPES].join(",");

function WorkspaceIconRow({ workspace }: { readonly workspace: FideWorkspace }): ReactNode {
  const { WorkspaceIconPicker } = useFideAuthContext();
  const generateUploadUrl = useMutation(fideApi.workspaces.generateIconUploadUrl);
  const updateIcon = useMutation(fideApi.workspaces.updateIcon);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState<"save" | "upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const icon = workspace.icon;

  async function save(
    kind: "save" | "upload" | "remove",
    run: () => Promise<string | null>,
    failure: string,
  ) {
    setBusy(kind);
    setError(null);
    try {
      setError(await run());
    } catch (cause) {
      setError(fideErrorMessage(cause, failure));
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File): Promise<string | null> {
    const uploadUrl = await generateUploadUrl({ workspaceId: workspace.publicId });
    const response = await fetch(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": file.type },
      body: file,
    });
    if (!response.ok) throw new Error("Upload failed");
    const { storageId } = (await response.json()) as { storageId?: GenericId<"_storage"> };
    if (!storageId) throw new Error("Missing storage ID");
    return updateIcon({ workspaceId: workspace.publicId, icon: { kind: "image", storageId } });
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setError("Use a PNG, JPEG, WebP, GIF, or AVIF image.");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError("Workspace image must be 2 MB or smaller.");
      return;
    }
    void save("upload", () => upload(file), "Could not upload image. Check your connection.");
  }

  return (
    <SettingsRow
      title="Icon"
      description="Shown in the workspace switcher across Fide apps. Choose an icon, emoji, or monogram, or upload a PNG, JPEG, WebP, GIF, or AVIF image up to 2 MB."
      error={error}
      control={
        <div className="flex flex-wrap items-center gap-3">
          <WorkspaceAvatar seed={workspace.publicId} icon={icon} className="size-9" />
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() => setPickerOpen(true)}
          >
            {busy === "save" ? "Saving…" : "Choose icon"}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT_IMAGES}
            className="sr-only"
            aria-label="Workspace icon image"
            disabled={busy !== null}
            onChange={onFileChange}
          />
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() => inputRef.current?.click()}
          >
            {busy === "upload" ? "Uploading…" : "Upload image"}
          </Button>
          {icon ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy !== null}
              onClick={() =>
                void save(
                  "remove",
                  () => updateIcon({ workspaceId: workspace.publicId, icon: null }),
                  "Could not remove the icon. Check your connection.",
                )
              }
            >
              {busy === "remove" ? "Removing…" : "Remove"}
            </Button>
          ) : null}
          {pickerOpen ? (
            <WorkspaceIconPicker
              open
              current={icon && icon.kind !== "image" ? icon : null}
              workspaceName={workspace.name}
              onOpenChange={setPickerOpen}
              onSelect={(choice) =>
                void save(
                  "save",
                  () => updateIcon({ workspaceId: workspace.publicId, icon: choice }),
                  "Could not save the icon. Check your connection.",
                )
              }
            />
          ) : null}
        </div>
      }
    />
  );
}

function FieldRow({
  title,
  description,
  label,
  initialValue,
  maxLength = 80,
  onSubmit,
}: {
  readonly title: string;
  readonly description?: ReactNode;
  readonly label: string;
  readonly initialValue?: string;
  readonly maxLength?: number;
  readonly onSubmit: (value: string) => Promise<unknown>;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value")).trim();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
    } catch (cause) {
      setError(fideErrorMessage(cause, "Could not save. Check your connection."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsRow
      title={title}
      description={description}
      error={error}
      control={
        <form
          onSubmit={(event) => void submit(event)}
          aria-busy={busy}
          className="flex w-full items-center gap-2 @min-[32rem]/settings-row:w-72"
        >
          <Input
            name="value"
            aria-label={label}
            defaultValue={initialValue}
            required
            maxLength={maxLength}
            disabled={busy}
          />
          <Button type="submit" variant="outline" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
        </form>
      }
    />
  );
}
