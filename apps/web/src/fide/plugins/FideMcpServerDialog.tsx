import type { McpServerConfig } from "@t3tools/contracts";
import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import {
  configOf,
  draftOf,
  draftProblem,
  keepsSavedValue,
  newVariableDraft,
  type McpServerDraft,
  type McpServerDraftProblem,
  type McpVariableDraft,
} from "../../components/settings/mcpServerForm.logic";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import {
  applyMcpServerJsonToDraft,
  mcpServerDraftToJson,
  parseMcpServerJson,
  STORED_SECRET_PLACEHOLDER,
} from "./fideMcpServerJson";

/**
 * Fide's unified MCP server editor for both environment-wide and project-scoped servers.
 * Reuses upstream's `mcpServerForm.logic` (OAuth client registration + variable-URL validation)
 * and layers Fide's `Form | JSON` mode and vendor-snippet paste on top.
 */
export function FideMcpServerDialog({
  open,
  onOpenChange,
  scopeLabel,
  initial,
  takenNames,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly scopeLabel: string;
  readonly initial: { readonly name: string; readonly config: McpServerConfig } | null;
  readonly takenNames: ReadonlySet<string>;
  readonly onSave: (server: { name: string; config: McpServerConfig }) => void;
}) {
  const formId = useId();
  const [draft, setDraft] = useState<McpServerDraft>(() =>
    initial ? draftOf(initial.name, initial.config.transport) : draftOf(""),
  );
  const [mode, setMode] = useState<"form" | "json">("form");
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const problem = attempted ? draftProblem(draft, takenNames) : undefined;
  const http = draft.kind === "http";
  const hasStoredSecrets = draft.variables.some((variable) => keepsSavedValue(variable));

  const update = (patch: Partial<McpServerDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));

  const updateVariable = (id: number, patch: Partial<McpVariableDraft>) =>
    update({
      variables: draft.variables.map((variable) =>
        variable.id === id ? { ...variable, ...patch } : variable,
      ),
    });

  const applyPaste = (text: string) => {
    setPaste(text);
    if (text.trim().length === 0) {
      setPasteError(false);
      return;
    }
    const parsed = parseMcpServerJson(text);
    setPasteError(parsed === null);
    if (parsed !== null) {
      setDraft((current) => ({
        ...parsed,
        name: parsed.name || current.name,
        oauth: current.oauth,
      }));
    }
  };

  const switchMode = (next: "form" | "json") => {
    if (next === mode) return;
    if (next === "json") {
      setJsonText(mcpServerDraftToJson(draft));
      setJsonError(null);
      setMode("json");
      return;
    }
    const parsed = applyMcpServerJsonToDraft(jsonText, draft);
    if (!parsed.ok) {
      setJsonError(parsed.message);
      return;
    }
    setDraft(parsed.draft);
    setJsonError(null);
    setMode("form");
  };

  const submit = () => {
    let activeDraft = draft;
    if (mode === "json") {
      const parsed = applyMcpServerJsonToDraft(jsonText, draft);
      if (!parsed.ok) {
        setJsonError(parsed.message);
        return;
      }
      activeDraft = parsed.draft;
      setDraft(activeDraft);
      setJsonError(null);
    }
    setAttempted(true);
    const nextProblem = draftProblem(activeDraft, takenNames);
    if (nextProblem !== undefined) {
      if (mode === "json") {
        setJsonError(problemSummary(nextProblem));
      }
      return;
    }
    onSave({
      name: activeDraft.name.trim(),
      config: configOf(activeDraft, initial?.config),
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle>
              {initial ? `Edit ${initial.name}` : "Add an MCP server"}
            </DialogTitle>
            <ToggleGroup
              aria-label="Edit mode"
              value={[mode]}
              onValueChange={(values) => {
                const next = values[0];
                if (next === "form" || next === "json") switchMode(next);
              }}
            >
              <ToggleGroupItem value="form">Form</ToggleGroupItem>
              <ToggleGroupItem value="json">JSON</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <DialogDescription>Saved on {scopeLabel}.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {mode === "json" ? (
              <div className="grid gap-2">
                <Label render={<span />}>Server JSON</Label>
                <Textarea
                  value={jsonText}
                  rows={12}
                  spellCheck={false}
                  aria-invalid={jsonError !== null}
                  onChange={(event) => {
                    setJsonText(event.target.value);
                    setJsonError(null);
                  }}
                />
                {hasStoredSecrets ? (
                  <p className="text-xs text-muted-foreground">
                    Saved secrets appear as <code>{STORED_SECRET_PLACEHOLDER}</code>. Leave that
                    placeholder unchanged to keep the stored value, replace it to update, or remove
                    the key to delete it.
                  </p>
                ) : null}
                {draft.oauth.manual ? (
                  <p className="text-xs text-muted-foreground">
                    OAuth client registration is preserved when editing JSON; switch to Form mode to
                    change it.
                  </p>
                ) : null}
                {jsonError !== null ? (
                  <p role="alert" className="text-xs text-destructive-foreground">
                    {jsonError}
                  </p>
                ) : null}
              </div>
            ) : (
              <>
                {initial === null ? (
                  <Field label="Paste MCP config JSON (optional)">
                    <Textarea
                      value={paste}
                      rows={3}
                      spellCheck={false}
                      placeholder={'{"mcpServers": {"my-server": {"command": "npx", "args": [...]}}}'}
                      aria-invalid={pasteError}
                      onChange={(event) => applyPaste(event.target.value)}
                    />
                    {pasteError ? (
                      <span role="alert" className="text-xs text-destructive-foreground">
                        Couldn't find a server with a command or URL in that JSON.
                      </span>
                    ) : null}
                  </Field>
                ) : null}
                <Field label="Name" problem={problem?.field === "name" ? problem : undefined}>
                  <Input
                    value={draft.name}
                    disabled={initial !== null}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={problem?.field === "name"}
                    onChange={(event) => update({ name: event.target.value })}
                  />
                </Field>
                {initial === null ? (
                  <ToggleGroup
                    aria-label="How Fide reaches it"
                    value={[draft.kind]}
                    onValueChange={(values) => {
                      const kind = values[0];
                      if (kind === "stdio" || kind === "http") update({ kind });
                    }}
                  >
                    <ToggleGroupItem value="stdio">Command</ToggleGroupItem>
                    <ToggleGroupItem value="http">URL</ToggleGroupItem>
                  </ToggleGroup>
                ) : null}
                {http ? (
                  <Field label="URL" problem={problem?.field === "url" ? problem : undefined}>
                    <Input
                      value={draft.url}
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://"
                      aria-invalid={problem?.field === "url"}
                      onChange={(event) => update({ url: event.target.value })}
                    />
                  </Field>
                ) : (
                  <>
                    <Field
                      label="Command"
                      problem={problem?.field === "command" ? problem : undefined}
                    >
                      <Input
                        value={draft.command}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="npx"
                        aria-invalid={problem?.field === "command"}
                        onChange={(event) => update({ command: event.target.value })}
                      />
                    </Field>
                    <Field label="Arguments, one per line">
                      <Textarea
                        value={draft.args}
                        rows={3}
                        spellCheck={false}
                        onChange={(event) => update({ args: event.target.value })}
                      />
                    </Field>
                  </>
                )}
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label render={<span />}>
                      {http ? "Headers" : "Environment variables"}
                    </Label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => update({ variables: [...draft.variables, newVariableDraft()] })}
                    >
                      <PlusIcon aria-hidden />
                      {http ? "Add header" : "Add variable"}
                    </Button>
                  </div>
                  {draft.variables.map((variable) => (
                    <VariableRow
                      key={variable.id}
                      variable={variable}
                      http={http}
                      problem={
                        problem?.field === "variable" && problem.id === variable.id
                          ? problem
                          : undefined
                      }
                      onChange={(patch) => updateVariable(variable.id, patch)}
                      onRemove={() =>
                        update({ variables: draft.variables.filter(({ id }) => id !== variable.id) })
                      }
                    />
                  ))}
                  <p className="text-xs text-muted-foreground">
                    Write <code>{"${NAME}"}</code> to read a value from the environment's variables
                    instead of saving it here.
                  </p>
                </div>
                {http ? (
                  <div className="grid gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label render={<span />}>Client registration</Label>
                      <ToggleGroup
                        aria-label="Client registration"
                        value={[draft.oauth.manual ? "manual" : "automatic"]}
                        onValueChange={(values) => {
                          const choice = values[0];
                          if (choice === "automatic" || choice === "manual") {
                            update({ oauth: { ...draft.oauth, manual: choice === "manual" } });
                          }
                        }}
                      >
                        <ToggleGroupItem value="automatic">Automatic</ToggleGroupItem>
                        <ToggleGroupItem value="manual">Manual</ToggleGroupItem>
                      </ToggleGroup>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {draft.oauth.manual
                        ? "Use a client you registered with the server, for servers such as Google's that don't let Fide register one."
                        : "Fide registers a client itself when the server signs in with OAuth and allows it."}
                    </p>
                    {draft.oauth.manual ? (
                      <>
                        <Field
                          label="Client ID"
                          problem={problem?.field === "clientId" ? problem : undefined}
                        >
                          <Input
                            value={draft.oauth.clientId}
                            autoComplete="off"
                            spellCheck={false}
                            aria-invalid={problem?.field === "clientId"}
                            onChange={(event) =>
                              update({ oauth: { ...draft.oauth, clientId: event.target.value } })
                            }
                          />
                        </Field>
                        <Field label="Client secret">
                          <Input
                            type="password"
                            value={draft.oauth.clientSecret}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder={
                              draft.oauth.secretSaved
                                ? "Saved. Type to replace it."
                                : "Only if the client has one"
                            }
                            onChange={(event) =>
                              update({
                                oauth: { ...draft.oauth, clientSecret: event.target.value },
                              })
                            }
                          />
                        </Field>
                        <Field
                          label="Issuer, if not the server's own"
                          problem={problem?.field === "issuer" ? problem : undefined}
                        >
                          <Input
                            value={draft.oauth.issuer}
                            inputMode="url"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="https://"
                            aria-invalid={problem?.field === "issuer"}
                            onChange={(event) =>
                              update({ oauth: { ...draft.oauth, issuer: event.target.value } })
                            }
                          />
                        </Field>
                        <Field
                          label="Token endpoint, if not on the issuer's address"
                          problem={problem?.field === "tokenEndpoint" ? problem : undefined}
                        >
                          <Input
                            value={draft.oauth.tokenEndpoint}
                            inputMode="url"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="https://"
                            aria-invalid={problem?.field === "tokenEndpoint"}
                            onChange={(event) =>
                              update({
                                oauth: { ...draft.oauth, tokenEndpoint: event.target.value },
                              })
                            }
                          />
                        </Field>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId}>
            {initial ? "Save" : "Add server"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function problemSummary(problem: McpServerDraftProblem): string {
  switch (problem.field) {
    case "name":
      return problem.reason === "taken"
        ? "A server with this name already exists."
        : "Use lowercase letters, digits, - and _, starting with a letter.";
    case "command":
      return "Enter the command that starts the server.";
    case "url":
      return problem.reason === "missing"
        ? "Enter the server's URL."
        : "Enter an http:// or https:// URL.";
    case "clientId":
      return "Enter the client ID you registered.";
    case "issuer":
    case "tokenEndpoint":
      return "Enter an http:// or https:// URL.";
    case "variable":
      return problem.reason === "name"
        ? "Give it a name without spaces."
        : problem.reason === "duplicate"
          ? "This name is already used above."
          : "Enter a value, or remove it.";
  }
}

function Field({
  label,
  problem,
  children,
}: {
  readonly label: ReactNode;
  readonly problem?: McpServerDraftProblem | undefined;
  readonly children: ReactNode;
}) {
  return (
    <label className="grid gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {problem === undefined ? null : (
        <span role="alert" className="text-xs text-destructive-foreground">
          {problemSummary(problem)}
        </span>
      )}
    </label>
  );
}

function VariableRow({
  variable,
  http,
  problem,
  onChange,
  onRemove,
}: {
  readonly variable: McpVariableDraft;
  readonly http: boolean;
  readonly problem: McpServerDraftProblem | undefined;
  readonly onChange: (patch: Partial<McpVariableDraft>) => void;
  readonly onRemove: () => void;
}) {
  const saved = keepsSavedValue(variable);
  return (
    <div className="grid gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
        <Input
          size="sm"
          className="sm:w-44 sm:shrink-0"
          value={variable.name}
          autoComplete="off"
          spellCheck={false}
          placeholder={http ? "Authorization" : "API_KEY"}
          aria-label={http ? "Header name" : "Variable name"}
          aria-invalid={problem?.reason === "name" || problem?.reason === "duplicate"}
          onChange={(event) => onChange({ name: event.target.value })}
        />
        <Input
          size="sm"
          className="min-w-0 flex-1"
          type={variable.sensitive ? "password" : "text"}
          value={variable.value}
          autoComplete="off"
          spellCheck={false}
          placeholder={saved ? "Saved. Type to replace it." : "Value"}
          aria-label={http ? `Value of header ${variable.name}` : `Value of ${variable.name}`}
          aria-invalid={problem?.reason === "value"}
          onChange={(event) => onChange({ value: event.target.value })}
        />
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <Checkbox
            checked={variable.sensitive}
            disabled={saved}
            onCheckedChange={(checked) => onChange({ sensitive: checked })}
          />
          Secret
        </label>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-destructive"
          aria-label={http ? "Remove header" : "Remove variable"}
          onClick={onRemove}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {problem === undefined ? null : (
        <span role="alert" className="text-xs text-destructive-foreground">
          {problemSummary(problem)}
        </span>
      )}
    </div>
  );
}
