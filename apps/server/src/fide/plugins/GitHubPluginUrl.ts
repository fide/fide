import * as Result from "effect/Result";

/** The one host plugins are fetched from: its credential is sent only where the URL names it. */
export const PLUGIN_GITHUB_HOST = "github.com";

export const GITHUB_URL_EXAMPLE = "https://github.com/owner/repo/tree/main/plugins/name";

export interface GitHubPluginLocation {
  /** `owner/name`. */
  readonly repository: string;
  /**
   * What followed `/tree/`, split at `/`: a branch, tag, or commit and then the folder, which
   * can't be told apart without asking the remote. Empty when the URL named only the repository.
   */
  readonly tree: readonly string[];
}

export interface RemoteRefs {
  readonly branches: ReadonlySet<string>;
  readonly tags: ReadonlySet<string>;
}

export type ResolvedTree =
  | { readonly kind: "branch" | "tag"; readonly name: string; readonly path: string }
  | { readonly kind: "commit"; readonly name: string; readonly path: string };

const ownerFormat = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const nameFormat = /^[A-Za-z0-9._-]+$/;
const commitFormat = /^[0-9a-f]{40}$/i;

/** Whether `text` is shaped like a URL, so it is read as one and not as a folder path. */
export const looksLikeUrl = (text: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(text);

const isCommitSha = (text: string): boolean => commitFormat.test(text);

const fail = (problem: string) => Result.fail(problem);

/**
 * Rejects what a path segment could do once it reaches a checkout: name git's own folder, name a
 * drive or stream, or turn into `.` or `..` where trailing dots and spaces are dropped (Windows).
 */
const unusableSegment = (decoded: string): boolean => {
  const trimmed = decoded.replace(/[. ]+$/, "");
  return (
    decoded === "" ||
    trimmed === "" ||
    decoded.toLowerCase() === ".git" ||
    trimmed.toLowerCase() === ".git" ||
    decoded.includes(":") ||
    decoded.includes("/") ||
    decoded.includes("\\") ||
    decoded.includes("\0")
  );
};

const decodeSegment = (segment: string): Result.Result<string, string> => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return fail(`The URL has a malformed escape in "${segment}".`);
  }
  if (unusableSegment(decoded)) return fail(`The URL has an unusable path segment "${segment}".`);
  return Result.succeed(decoded);
};

export const parseGitHubPluginUrl = (text: string): Result.Result<GitHubPluginLocation, string> => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fail(`"${text}" is not a valid URL. Use a URL like ${GITHUB_URL_EXAMPLE}.`);
  }
  if (url.hostname.toLowerCase() !== PLUGIN_GITHUB_HOST) {
    return fail(
      `Plugins can only be fetched from ${PLUGIN_GITHUB_HOST}; "${url.hostname || url.protocol}" is not supported. ` +
        `Clone the repository on this environment and install the plugin from its folder path instead.`,
    );
  }
  if (url.protocol !== "https:") {
    return fail(`Use an https:// URL: ${GITHUB_URL_EXAMPLE}.`);
  }
  if (url.username !== "" || url.password !== "") {
    return fail(
      "Remove the username and password from the URL; Fide uses the environment's own GitHub sign-in.",
    );
  }
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  const [owner, rawName, kind, ...rest] = segments;
  const name = rawName?.replace(/\.git$/i, "");
  if (
    owner === undefined ||
    name === undefined ||
    !ownerFormat.test(owner) ||
    !nameFormat.test(name) ||
    unusableSegment(rawName ?? "")
  ) {
    return fail(`The URL must name a repository, like ${GITHUB_URL_EXAMPLE}.`);
  }
  const repository = `${owner}/${name}`;
  if (kind === undefined) return Result.succeed({ repository, tree: [] });
  if (kind !== "tree") {
    return fail(
      `"/${kind}/" URLs are not supported. Paste the plugin folder's URL, like ${GITHUB_URL_EXAMPLE}.`,
    );
  }
  if (rest.length === 0) {
    return fail(`The URL names no branch after "/tree/". Use a URL like ${GITHUB_URL_EXAMPLE}.`);
  }
  const tree: string[] = [];
  for (const segment of rest) {
    const decoded = decodeSegment(segment);
    if (Result.isFailure(decoded)) return fail(decoded.failure);
    tree.push(decoded.success);
  }
  return Result.succeed({ repository, tree });
};

/**
 * A branch name can contain `/`, so `tree/a/b/c` may be branch `a` with folder `b/c`, or branch
 * `a/b` with folder `c`. The longest prefix that names a branch or tag on the remote wins; a
 * 40-character commit follows only when none does.
 */
export const resolveTree = (
  tree: readonly string[],
  refs: RemoteRefs,
): Result.Result<ResolvedTree, string> => {
  for (let length = tree.length; length >= 1; length--) {
    const name = tree.slice(0, length).join("/");
    const path = tree.slice(length).join("/");
    if (refs.branches.has(name)) return Result.succeed({ kind: "branch", name, path });
    if (refs.tags.has(name)) return Result.succeed({ kind: "tag", name, path });
  }
  const [first = "", ...rest] = tree;
  if (isCommitSha(first)) {
    return Result.succeed({ kind: "commit", name: first.toLowerCase(), path: rest.join("/") });
  }
  return fail(
    `No branch or tag on the remote matches the start of "${tree.join("/")}". ` +
      `Use a branch, a tag, or a full 40-character commit in the URL.`,
  );
};

export interface RemoteRefList extends RemoteRefs {
  /** The branch `HEAD` points to; null when the remote didn't say. */
  readonly defaultBranch: string | null;
}

/** Reads `git ls-remote --symref <remote> HEAD 'refs/heads/*' 'refs/tags/*'`. */
export const parseLsRemote = (output: string): RemoteRefList => {
  const branches = new Set<string>();
  const tags = new Set<string>();
  let defaultBranch: string | null = null;
  for (const line of output.split("\n")) {
    const symref = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line);
    if (symref !== null) {
      defaultBranch = symref[1] ?? null;
      continue;
    }
    const ref = /^[0-9a-f]{40,64}\trefs\/(heads|tags)\/(.+)$/.exec(line);
    if (ref === null) continue;
    const [, kind, name = ""] = ref;
    // A peeled tag line repeats the tag's name.
    if (name.endsWith("^{}")) continue;
    (kind === "heads" ? branches : tags).add(name);
  }
  return { branches, tags, defaultBranch };
};
