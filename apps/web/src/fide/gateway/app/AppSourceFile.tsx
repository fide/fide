import { normalizeLineBreaks, type FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { useId, useState } from "react";
import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { useEditableAfterHighlight } from "~/components/files/useEditableAfterHighlight";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";

const createEditor: EditorFactory<undefined, undefined> = (type, options, key) =>
  new Editor(type, options, key);

type Props = {
  path: string;
  contents: string;
  editable: boolean;
  wordWrap: boolean;
  onChange: (text: string) => void;
};

export default function AppSourceFile(props: Props) {
  return (
    <DiffWorkerPoolProvider>
      <Surface {...props} />
    </DiffWorkerPoolProvider>
  );
}

function Surface({ path, contents, editable, wordWrap, onChange }: Props) {
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  // Only remount for a different file or a discarded draft. Echoing each edit resets undo history.
  const id = useId();
  const [file] = useState<FileContents>(() => ({
    name: path,
    contents,
    cacheKey: "app-source:" + id,
  }));
  const { ready, onPostRender } = useEditableAfterHighlight(file);
  const [baseline] = useState(() => normalizeLineBreaks(file.contents));
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer
        className="file-preview-virtualizer min-h-0 flex-1 overflow-auto [container-type:size]"
        config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
      >
        <File
          file={file}
          edit={editable && ready}
          onEditChange={({ file: next }) => {
            const text =
              normalizeLineBreaks(next.contents) === baseline ? file.contents : next.contents;
            if (editable && text !== contents) onChange(text);
          }}
          options={{
            disableFileHeader: true,
            // Pierre scrolls horizontally inside the shadow root. Fill the viewport even for short files.
            unsafeCSS:
              "[data-file] [data-code] { min-height: 100cqh; box-sizing: border-box; align-content: start; }",
            overflow: wordWrap ? "wrap" : "scroll",
            theme,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            themeType: resolvedTheme,
            onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
          }}
          className="min-h-full"
        />
      </Virtualizer>
    </EditProvider>
  );
}
