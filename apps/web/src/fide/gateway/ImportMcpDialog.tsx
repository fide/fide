import { GlobeIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "~/components/ui/button";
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
import { toastManager } from "~/components/ui/toast";
import type { FideWorkspace } from "../workspaceApi";
import { CreateAppDialog } from "./app/CreateAppDialog";
import { formatGatewayErrorSummary, validateMcpImportInput } from "./gatewayApps.logic";
import { gatewayClient } from "./gatewayClient";
import { refreshGatewayWorkspace } from "./gatewayQueries";
import type { GatewayApp } from "./gatewaySchemas";

export function ImportMcpDialog({
  workspace,
  initial,
  onClose,
  onImported,
}: {
  readonly workspace: FideWorkspace;
  readonly initial?: { readonly name: string; readonly url: string };
  readonly onClose: () => void;
  readonly onImported: (app: GatewayApp) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsAgent, setNeedsAgent] = useState(false);
  const [agentDescription, setAgentDescription] = useState<string | null>(null);
  const clearError = () => {
    setError(null);
    setNeedsAgent(false);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    clearError();
    const validated = validateMcpImportInput({ name, url });
    if (!validated.ok) {
      setError(validated.message);
      return;
    }
    setSubmitting(true);
    const result = await gatewayClient.importMcpApp(workspace.publicId, {
      name: validated.name,
      url: validated.url,
    });
    setSubmitting(false);
    if (!result.ok) {
      setNeedsAgent(
        result.error.kind === "api_error" && result.error.code === "agent_setup_required",
      );
      setError(formatGatewayErrorSummary(result.error));
      return;
    }
    toastManager.add({ type: "success", title: `Added ${result.data.name}` });
    onClose();
    onImported(result.data);
  };

  if (agentDescription !== null)
    return (
      <CreateAppDialog
        workspace={workspace}
        initialDescription={agentDescription}
        close={onClose}
        refresh={() => refreshGatewayWorkspace(workspace.publicId)}
      />
    );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Create from an MCP server</DialogTitle>
          <DialogDescription>
            Turn a remote MCP server into an app by its URL. Servers that use OAuth or no sign-in
            can be added directly.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {needsAgent ? (
            <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
              <p>
                This server can’t be added directly. It may need an API key or other setup. Your
                agent can build the app and help you connect it.
              </p>
              <Button
                size="sm"
                onClick={() =>
                  setAgentDescription(
                    `Connect the MCP server at ${url.trim()}. Name the app "${name.trim()}".`,
                  )
                }
              >
                Create with an agent
              </Button>
            </div>
          ) : error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}

          <form
            id="gateway-import-mcp-form"
            className="space-y-3"
            onSubmit={(event) => void handleSubmit(event)}
          >
            <div className="space-y-1.5">
              <Label htmlFor="gateway-mcp-name">App name</Label>
              <Input
                id="gateway-mcp-name"
                size="sm"
                required
                placeholder="Linear MCP"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  clearError();
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gateway-mcp-url">Server URL</Label>
              <Input
                id="gateway-mcp-url"
                size="sm"
                type="url"
                required
                placeholder="https://mcp.example.com/mcp"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  clearError();
                }}
              />
            </div>
          </form>
          {!needsAgent && (
            <p className="text-sm text-muted-foreground">
              OpenAPI spec, API key or another service?{" "}
              <button
                type="button"
                disabled={submitting}
                className="cursor-pointer text-foreground underline underline-offset-4"
                onClick={() => setAgentDescription("")}
              >
                Start from scratch
              </button>
            </p>
          )}
        </DialogPanel>

        <DialogFooter>
          <DialogClose render={<Button size="sm" variant="outline" disabled={submitting} />}>
            Cancel
          </DialogClose>
          <Button
            size="sm"
            type="submit"
            form="gateway-import-mcp-form"
            disabled={submitting || name.trim().length === 0 || url.trim().length === 0}
          >
            <GlobeIcon className="size-3.5" aria-hidden />
            {submitting ? "Adding…" : "Add app"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
