import { useQueries } from "convex/react";
import { useFideSigningOut } from "@fide-work/auth/react";
import { ConvexError } from "convex/values";
import { type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";

// Separate hook boundary so React Compiler keys `queries` on the serialized `argsKey` rather than raw `args`.
function useQueriesByKey<Query extends FunctionReference<"query">>(
  query: Query,
  argsKey: string | null,
) {
  const queries = argsKey === null ? {} : { result: { query, args: JSON.parse(argsKey) } };
  return useQueries(queries);
}

/**
 * `useQuery` for queries that need a signed-in user. Signing out deletes the session on the server,
 * which reruns live queries and fails them with "Unauthenticated" before the client learns it is
 * signed out. `useQuery` throws that, which unmounts the whole app. This hook reports it as no
 * result yet and still throws every other failure. Pass "skip" while signed out.
 */
export function useSignedInQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query> | "skip",
): FunctionReturnType<Query> | undefined {
  const skip = useFideSigningOut() || args === "skip";
  const argsKey = skip ? null : JSON.stringify(args);
  const { result } = useQueriesByKey(query, argsKey);
  if (result instanceof ConvexError && result.data === "Unauthenticated") return undefined;
  if (result instanceof Error) throw result;
  return result;
}
