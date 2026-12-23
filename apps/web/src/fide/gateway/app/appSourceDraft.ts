import type { SourceEntry } from "./appSchemas";

export function updateSourceText(files: readonly SourceEntry[], path: string, content: string) {
  return files.map((file) =>
    file.path === path && "content" in file && !file.encoding ? { path, content } : file,
  );
}

export function sourceChanged(original: readonly SourceEntry[], files: readonly SourceEntry[]) {
  return (
    files.length !== original.length ||
    files.some((file, index) => {
      const previous = original[index];
      if (file === previous) return false;
      if (!previous || file.path !== previous.path) return true;
      if ("object" in file || "object" in previous) return true;
      return file.encoding !== previous.encoding || file.content !== previous.content;
    })
  );
}

export function sourceStatus(dirty: boolean, saved: string, deployed: string | null | undefined) {
  if (dirty) return "Unsaved changes";
  if (deployed === undefined) return "Not deployed";
  if (deployed === null) return "Deployed revision unknown";
  return deployed === saved ? "Up to date" : "Undeployed changes";
}
