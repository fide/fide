import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { lazy, Suspense, useState, type ReactNode } from "react";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useClientSettings } from "~/hooks/useSettings";
import { ToolsLoading } from "../ToolsLoading";
import { renderAppMarkdown } from "./app/appMarkdown";
import type { SourceEntry } from "./app/appSchemas";
import { describeSource } from "./executorCatalog";

const AppSourceFile = lazy(() => import("./app/AppSourceFile"));

export function CatalogReview({ preview, children }: { preview: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col-reverse justify-end gap-6 lg:h-full lg:flex-row lg:justify-start">
      <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1">{preview}</div>
      <div className="shrink-0 lg:w-72 lg:overflow-y-auto">{children}</div>
    </div>
  );
}

type View = "About" | "Skills" | "Source";

export function SourcePreview({ files }: { files: readonly [SourceEntry, ...SourceEntry[]] }) {
  const [{ readme, skills }] = useState(() => describeSource(files));
  const [view, setView] = useState<View>(readme ? "About" : "Source");
  const views: { id: View; label: string }[] = [
    ...(readme ? [{ id: "About" as const, label: "About" }] : []),
    ...(skills.length ? [{ id: "Skills" as const, label: `Skills (${skills.length})` }] : []),
    { id: "Source", label: `Source (${files.length})` },
  ];
  return (
    <section aria-label="App preview" className="flex min-h-0 flex-1 flex-col gap-3">
      <ToggleGroup
        aria-label="Preview"
        className="shrink-0"
        value={[view]}
        onValueChange={([next]) => {
          const selected = views.find((item) => item.id === next);
          if (selected) setView(selected.id);
        }}
      >
        {views.map((item) => (
          <ToggleGroupItem key={item.id} value={item.id}>
            {item.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {view === "Source" ? (
        <SourceFiles files={files} />
      ) : (
        <div
          key={view}
          className="min-h-0 flex-1 space-y-4 rounded-lg border p-5 lg:overflow-y-auto lg:overscroll-contain"
        >
          {view === "About" && readme ? (
            <Markdown text={readme} />
          ) : (
            skills.map((skill) => (
              <details key={skill.name}>
                <summary className="cursor-pointer font-medium wrap-anywhere">{skill.name}</summary>
                <div className="pt-3">
                  <Markdown text={maskMarkdownFrontmatter(skill.content)} />
                </div>
              </details>
            ))
          )}
        </div>
      )}
    </section>
  );
}

function Markdown({ text }: { text: string }) {
  return (
    <article className="chat-markdown max-w-3xl text-sm leading-relaxed wrap-anywhere">
      {renderAppMarkdown(text)}
    </article>
  );
}

function SourceFiles({ files }: { files: readonly [SourceEntry, ...SourceEntry[]] }) {
  const wordWrap = useClientSettings((settings) => settings.wordWrap);
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      files.findIndex((file) => file.path === "index.ts"),
    ),
  );
  const file = files[index] ?? files[0];
  return (
    <>
      <Select<number>
        value={index}
        onValueChange={(value) => {
          if (value !== null) setIndex(value);
        }}
      >
        <SelectTrigger aria-label="Source file" size="sm" className="w-full min-w-0 shrink-0">
          <SelectValue>{file.path}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {files.map((item, i) => (
            <SelectItem key={item.path} value={i}>
              <span className="break-all">{item.path}</span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <div className="flex h-96 flex-col overflow-hidden rounded-lg border lg:h-auto lg:min-h-0 lg:flex-1">
        {"content" in file && !file.encoding ? (
          <Suspense fallback={<ToolsLoading label="Opening source" />}>
            <AppSourceFile
              key={file.path}
              path={file.path}
              contents={file.content}
              editable={false}
              wordWrap={wordWrap}
              onChange={() => undefined}
            />
          </Suspense>
        ) : (
          <p className="p-4 text-muted-foreground">
            Binary or externally stored file. Preview unavailable.
          </p>
        )}
      </div>
    </>
  );
}
