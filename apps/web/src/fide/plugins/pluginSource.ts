import type { FidePluginSource } from "@t3tools/contracts";

/** Only decides what the install field shows; the server decides what the text means. */
export const looksLikeUrl = (text: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(text.trim());

/** Public example plugins with a root `marketplace.json`, offered as a one-click source. */
export const EXAMPLE_PLUGINS_URL = "https://github.com/ChrisLally/fide-plugins";

export const shortCommit = (source: FidePluginSource): string => source.commit.slice(0, 7);

/** The plugin's folder on GitHub at the commit it was fetched at. */
export const githubTreeUrl = (source: FidePluginSource): string => {
  const folder =
    source.path === "" ? "" : `/${source.path.split("/").map(encodeURIComponent).join("/")}`;
  return `https://github.com/${source.repository}/tree/${source.commit}${folder}`;
};

/** `owner/repo` or `owner/repo/path/to/plugin`. */
export const sourceLabel = (source: FidePluginSource): string =>
  source.path === "" ? source.repository : `${source.repository}/${source.path}`;

/**
 * A URL for `source` that names its recorded ref, so another environment fetches the same
 * branch or tag (and lands on a newer commit if it moved), not only the commit installed here.
 */
export const githubInstallUrl = (source: FidePluginSource): string => {
  const segments = [
    ...source.ref.split("/"),
    ...(source.path === "" ? [] : source.path.split("/")),
  ];
  return `https://github.com/${source.repository}/tree/${segments.map(encodeURIComponent).join("/")}`;
};

/** Whether a fetch landed on another commit than the one a plugin is installed at elsewhere. */
export const commitDiffers = (recorded: FidePluginSource, fetched: FidePluginSource | undefined) =>
  fetched !== undefined && fetched.commit !== recorded.commit;
