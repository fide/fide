import type { FidePluginInspectFileEntry } from "@t3tools/contracts";

/** One line of a skill folder summary: a top-level file, or a folder with its listed contents. */
export type SkillFolderEntry =
  | { readonly kind: "file"; readonly path: string; readonly size: number }
  | {
      readonly kind: "folder";
      readonly name: string;
      readonly fileCount: number;
      readonly size: number;
    };

/** Groups a skill's listed files by top-level entry: folders first, then files, each by name. */
export function summarizeSkillFolder(
  files: readonly FidePluginInspectFileEntry[],
): readonly SkillFolderEntry[] {
  const folders = new Map<string, { fileCount: number; size: number }>();
  const topFiles: Array<SkillFolderEntry & { kind: "file" }> = [];
  for (const file of files) {
    const slash = file.path.indexOf("/");
    if (slash === -1) {
      topFiles.push({ kind: "file", path: file.path, size: file.size });
      continue;
    }
    const name = file.path.slice(0, slash);
    const folder = folders.get(name) ?? { fileCount: 0, size: 0 };
    folders.set(name, { fileCount: folder.fileCount + 1, size: folder.size + file.size });
  }
  const byName = (left: string, right: string) => left.localeCompare(right);
  return [
    ...[...folders.entries()]
      .toSorted(([left], [right]) => byName(left, right))
      .map(([name, folder]) => ({ kind: "folder" as const, name, ...folder })),
    ...topFiles.toSorted((left, right) => byName(left.path, right.path)),
  ];
}
