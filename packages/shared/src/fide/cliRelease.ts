export const FIDE_CLI_RELEASE_REPOSITORY = "fide/fide";
export const UPSTREAM_CLI_RELEASE_REPOSITORY = "pingdotgg/t3code";
export const FIDE_CLI_ARCHIVE_PREFIX = "fide";

export const FIDE_CLI_RELEASE_API_URL = `https://api.github.com/repos/${FIDE_CLI_RELEASE_REPOSITORY}/releases`;

export function fideCliReleasesPageUrl(fideServer: boolean): string {
  return `https://github.com/${fideServer ? FIDE_CLI_RELEASE_REPOSITORY : UPSTREAM_CLI_RELEASE_REPOSITORY}/releases`;
}

export function fideCliReleaseIndexPageUrl(
  page: number,
  pageSize = 100,
  fideServer = true,
): string {
  const base = fideServer
    ? FIDE_CLI_RELEASE_API_URL
    : `https://api.github.com/repos/${UPSTREAM_CLI_RELEASE_REPOSITORY}/releases`;
  return `${base}?per_page=${pageSize}&page=${page}`;
}
