import { useGT } from "gt-react";
import { useMutation } from "convex/react";
import type { GenericId } from "convex/values";
import {
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
  useRef,
  useState,
  lazy,
  Suspense,
} from "react";
import { type FideWorkspace, fideApi, fideErrorMessage } from "./workspaceApi";
import { SettingsRow, SettingsSection, WorkspaceAction } from "./WorkspaceLayout";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "~/components/ui/menu";
import { Input } from "~/components/ui/input";
import { WorkspaceAvatar } from "./WorkspaceAvatar";

const WorkspaceIconPicker = lazy(() =>
  import("~/components/settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

export function FideWorkspaceDetails({
  workspace,
}: {
  readonly workspace: FideWorkspace;
}): ReactNode {
  const gt = useGT();
  const rename = useMutation(fideApi.workspaces.rename);
  const updateSlug = useMutation(fideApi.workspaces.updateSlug);
  const editable = workspace.role === "owner";
  const workspaceId = workspace.publicId;
  return (
    <SettingsSection title={gt`Workspace details`}>
      <WorkspaceIconRow workspace={workspace} />
      <FieldRow
        editable={editable}
        key={`name:${workspace.name}`}
        title={gt`Name`}
        label={gt`Workspace name`}
        initialValue={workspace.name}
        onSubmit={(name) => rename({ workspaceId, name })}
      />
      <FieldRow
        editable={editable}
        key={`slug:${workspace.slug}`}
        title={gt`URL`}
        description={gt`Used in fide.work links. Changing it makes links using the old URL stop working.`}
        label={gt`Workspace URL`}
        prefix="https://fide.work/"
        initialValue={workspace.slug}
        maxLength={40}
        onSubmit={(slug) => updateSlug({ workspaceId, slug })}
      />
      {!editable ? (
        <p className="pt-4 text-muted-foreground">{gt`Only a workspace owner can change its settings.`}</p>
      ) : null}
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
  const gt = useGT();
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
      setError(gt`Use a PNG, JPEG, WebP, GIF, or AVIF image.`);
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setError(gt`Workspace image must be 2 MB or smaller.`);
      return;
    }
    void save("upload", () => upload(file), gt`Could not upload image. Check your connection.`);
  }

  return (
    <SettingsRow
      title={gt`Icon`}
      error={error}
      control={
        <div className="flex flex-wrap items-center gap-4">
          <WorkspaceAvatar seed={workspace.publicId} icon={icon} className="size-12" />
          <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
          {workspace.role === "owner" ? (
            <Menu>
              <MenuTrigger render={<WorkspaceAction disabled={busy !== null} />}>
                {busy ? gt`Updating…` : gt`Update icon`}
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={() => setPickerOpen(true)}>{gt`Choose icon`}</MenuItem>
                <MenuItem onClick={() => inputRef.current?.click()}>{gt`Upload image`}</MenuItem>
                {icon ? (
                  <MenuItem
                    onClick={() =>
                      void save(
                        "remove",
                        () => updateIcon({ workspaceId: workspace.publicId, icon: null }),
                        gt`Could not remove the icon. Check your connection.`,
                      )
                    }
                  >{gt`Remove icon`}</MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPT_IMAGES}
            hidden
            disabled={busy !== null || workspace.role !== "owner"}
            onChange={onFileChange}
          />
          {pickerOpen ? (
            <Suspense fallback={null}>
              <WorkspaceIconPicker
                title={gt`Choose workspace icon`}
                open
                current={icon && icon.kind !== "image" ? icon : null}
                projectName={workspace.name}
                onOpenChange={setPickerOpen}
                onSelect={(choice) =>
                  void save(
                    "save",
                    () => updateIcon({ workspaceId: workspace.publicId, icon: choice }),
                    gt`Could not save the icon. Check your connection.`,
                  )
                }
              />
            </Suspense>
          ) : null}
        </div>
      }
    />
  );
}

function FieldRow({
  editable,
  title,
  description,
  label,
  initialValue,
  prefix,
  maxLength = 80,
  onSubmit,
}: {
  readonly editable: boolean;
  readonly title: string;
  readonly description?: ReactNode;
  readonly label: string;
  readonly initialValue: string;
  readonly prefix?: string;
  readonly maxLength?: number;
  readonly onSubmit: (value: string) => Promise<unknown>;
}): ReactNode {
  const gt = useGT();
  const prefixLabel = prefix ? <span className="text-muted-foreground">{prefix}</span> : null;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget).get("value")).trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value);
      setEditing(false);
    } catch (cause) {
      setError(fideErrorMessage(cause, gt`Could not save. Check your connection.`));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsRow
      title={title}
      description={editing && editable ? description : null}
      error={error}
      control={
        !editing || !editable ? (
          <div className="flex items-center justify-between gap-3">
            <span dir="auto">
              {prefixLabel}
              {initialValue}
            </span>
            {editable ? (
              <WorkspaceAction
                aria-label={label}
                onClick={() => setEditing(true)}
              >{gt`Edit`}</WorkspaceAction>
            ) : null}
          </div>
        ) : (
          <form
            onSubmit={(event) => void submit(event)}
            aria-busy={busy}
            className="flex w-full flex-wrap items-center gap-2"
          >
            <div className="flex min-w-0 flex-auto items-center gap-1">
              {prefixLabel}
              <Input
                autoFocus
                className="min-w-24 flex-1"
                name="value"
                aria-label={label}
                defaultValue={initialValue}
                required
                maxLength={maxLength}
                disabled={busy}
              />
            </div>
            <WorkspaceAction
              type="button"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
            >{gt`Cancel`}</WorkspaceAction>
            <WorkspaceAction type="submit" disabled={busy}>
              {busy ? gt`Saving…` : gt`Save`}
            </WorkspaceAction>
          </form>
        )
      }
    />
  );
}
