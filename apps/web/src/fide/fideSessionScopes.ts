import { AuthGrantScope, type AuthEnvironmentScope } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const isGrantScope = Schema.is(AuthGrantScope);

/** The scopes the editor can show as checked: the session's own, limited to what the caller can grant. */
export function editableSessionScopes(
  sessionScopes: ReadonlyArray<AuthEnvironmentScope>,
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>,
): ReadonlyArray<AuthGrantScope> {
  return sessionScopes.filter(
    (scope): scope is AuthGrantScope => isGrantScope(scope) && delegatableScopes.includes(scope),
  );
}

/** Scopes the session holds that the caller cannot grant, so saving would remove them. */
export function ungrantableSessionScopes(
  sessionScopes: ReadonlyArray<AuthEnvironmentScope>,
  delegatableScopes: ReadonlyArray<AuthEnvironmentScope>,
): ReadonlyArray<AuthEnvironmentScope> {
  return sessionScopes.filter((scope) => isGrantScope(scope) && !delegatableScopes.includes(scope));
}

export function sessionScopesChanged(
  initial: ReadonlyArray<AuthGrantScope>,
  selected: ReadonlyArray<AuthGrantScope>,
): boolean {
  const initialSet = new Set(initial);
  const selectedSet = new Set(selected);
  return (
    initialSet.size !== selectedSet.size || [...selectedSet].some((scope) => !initialSet.has(scope))
  );
}
