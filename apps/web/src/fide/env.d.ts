interface ImportMetaEnv {
  /** Fide backend for Fide Cloud. Unset builds run local-only, with no sign-in. */
  readonly VITE_CONVEX_URL?: string;
  /** Fide build id, e.g. `nightly.20261118.3c6b1ef`. Empty in local dev. */
  readonly VITE_FIDE_CODE_BUILD?: string;
  /** T3 Code commit this build is based on. Empty in local dev. */
  readonly VITE_T3CODE_BASE_COMMIT?: string;
  readonly VITE_T3CODE_BASE_DATE?: string;
}
