// Adapted from Executor's dashboard tools and app-skills components. See LICENSE.
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { renderAppMarkdown } from "./appMarkdown";
import type { skillDocument } from "./appSchemas";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { gatewayClient } from "../gatewayClient";
import { AppQuery, AppRead, Empty, type AppRef } from "./AppRead";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

// The overview and the full lists share these reads for this app and workspace.
export function appCatalog(workspace: string, app: string, version: string | null) {
  return {
    tools: Atom.make(
      Effect.promise((signal) =>
        gatewayClient.listAppTools(workspace, app, version ? { version } : undefined, { signal }),
      ),
    ).pipe(Atom.setIdleTTL(60_000)),
    skills: Atom.make(
      Effect.promise((signal) => gatewayClient.appSection(workspace, app, "skills", signal)),
    ).pipe(Atom.setIdleTTL(60_000)),
    workflows: Atom.make(
      Effect.promise((signal) => gatewayClient.appSection(workspace, app, "workflows", signal)),
    ).pipe(Atom.setIdleTTL(60_000)),
  };
}
export type CatalogProps = AppRef & { catalog: ReturnType<typeof appCatalog> };

export function EntryList({
  items,
}: {
  items: readonly { name: string; description?: string; title?: string }[];
}) {
  if (!items.length)
    return <span className="text-xs text-muted-foreground">None in this version</span>;
  return (
    <ul className="divide-y">
      {items.slice(0, 4).map((item) => (
        <li key={item.name} className="py-2">
          <p className="truncate text-sm">{item.title || item.name}</p>
          {item.description && (
            <p className="truncate text-xs text-muted-foreground">{item.description}</p>
          )}
        </li>
      ))}
      {items.length > 4 && (
        <li className="py-2 text-xs text-muted-foreground">+{items.length - 4} more</li>
      )}
    </ul>
  );
}

export function AppSkills({
  workspace,
  app,
  catalog,
  selected,
  file,
  onSelect,
}: CatalogProps & {
  selected: string | undefined;
  file: string | undefined;
  onSelect: (name: string, file?: string) => void;
}) {
  return (
    <div className="space-y-3">
      <AppQuery atom={catalog.skills}>
        {({ skills, version }) => {
          if (!skills.length) return <Empty>No skills in this version.</Empty>;
          if (!selected)
            return (
              <div className="divide-y">
                {skills.map((skill) => (
                  <button
                    type="button"
                    key={skill.name}
                    className="block w-full cursor-pointer space-y-1 rounded-lg p-3 text-start hover:bg-muted"
                    onClick={() => onSelect(skill.name)}
                  >
                    <span className="font-medium">{skill.name}</span>
                    <span className="block text-xs text-muted-foreground">{skill.description}</span>
                  </button>
                ))}
              </div>
            );
          return (
            <AppRead
              key={JSON.stringify([version, selected, file])}
              load={(signal) =>
                gatewayClient.appSkill(workspace, app, selected, version, file, signal)
              }
            >
              {(doc) => <SkillDocument doc={doc} onSelect={(next) => onSelect(selected, next)} />}
            </AppRead>
          );
        }}
      </AppQuery>
    </div>
  );
}

export const isMarkdown = (file: string) => /\.(md|markdown)$/i.test(file);

function SkillDocument({
  doc,
  onSelect,
}: {
  doc: typeof skillDocument.Type;
  onSelect: (file: string) => void;
}) {
  const [raw, setRaw] = useState(false);
  const markdown = isMarkdown(doc.file);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        {doc.files.length > 1 && (
          <div className="flex min-w-0 flex-wrap gap-1">
            {doc.files.map((file) =>
              file === doc.file ? (
                <span
                  key={file}
                  aria-current="page"
                  className="rounded-md bg-muted px-2 py-1 text-sm font-medium wrap-anywhere"
                >
                  {file}
                </span>
              ) : (
                <Button key={file} size="sm" variant="ghost" onClick={() => onSelect(file)}>
                  {file}
                </Button>
              ),
            )}
          </div>
        )}
        {markdown && (
          <Button
            size="sm"
            className="ms-auto"
            variant={raw ? "secondary" : "outline"}
            aria-pressed={raw}
            onClick={() => setRaw(!raw)}
          >
            Raw
          </Button>
        )}
      </div>
      {markdown && !raw ? (
        <article className="chat-markdown text-sm leading-relaxed wrap-anywhere">
          {renderAppMarkdown(maskMarkdownFrontmatter(doc.content))}
        </article>
      ) : (
        <pre className="rounded-lg border bg-muted/20 p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
          {doc.content}
        </pre>
      )}
    </div>
  );
}
