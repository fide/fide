import { type FunctionReference, makeFunctionReference } from "convex/server";
import type { WorkspaceIcon } from "@fide-work/ui";
import { ConvexError, type GenericId } from "convex/values";

// Hand-written references to the Fide backend, so the published types do not depend on the
// private `@fide-work/convex` package. `test/api.contract.ts` fails typechecking when a
// handler's arguments or result drift from these.

export type FideWorkspaceRole = "owner" | "member";

/** An icon a workspace owner picks rather than uploads. */
export type FideWorkspaceIconChoice = Exclude<WorkspaceIcon, { readonly kind: "image" }>;

export interface FideWorkspace {
  readonly publicId: string;
  readonly name: string;
  readonly slug: string;
  readonly icon: WorkspaceIcon | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly role: FideWorkspaceRole;
}

/** Identifies a workspace after a mutation that creates, renames, or joins one. */
export interface FideWorkspaceRef {
  readonly publicId: string;
  readonly slug: string;
}

export interface FideMember {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: FideWorkspaceRole;
}

export interface FideInvite {
  readonly token: string;
  readonly email?: string;
  readonly createdByUserId: string;
  readonly createdAt: number;
}

type Query<Args extends Record<string, unknown>, Result> = FunctionReference<
  "query",
  "public",
  Args,
  Result
>;
type Mutation<Args extends Record<string, unknown>, Result = null> = FunctionReference<
  "mutation",
  "public",
  Args,
  Result
>;
type Action<Args extends Record<string, unknown>, Result = null> = FunctionReference<
  "action",
  "public",
  Args,
  Result
>;

export interface FideApi {
  readonly workspaces: {
    readonly list: Query<Record<string, never>, FideWorkspace[]>;
    readonly get: Query<{ workspaceId: string }, FideWorkspace>;
    readonly create: Mutation<{ name: string }, FideWorkspaceRef>;
    readonly rename: Mutation<{ workspaceId: string; name: string }>;
    readonly updateSlug: Mutation<{ workspaceId: string; slug: string }, FideWorkspaceRef>;
    readonly generateIconUploadUrl: Mutation<{ workspaceId: string }, string>;
    /** Returns why an uploaded image was refused, or null once the icon is saved. */
    readonly updateIcon: Mutation<
      {
        workspaceId: string;
        icon: FideWorkspaceIconChoice | { kind: "image"; storageId: GenericId<"_storage"> } | null;
      },
      string | null
    >;
  };
  readonly members: {
    readonly list: Query<{ workspaceId: string }, FideMember[]>;
    readonly remove: Mutation<{ workspaceId: string; userId: string }>;
    readonly leave: Mutation<{ workspaceId: string }>;
  };
  readonly invites: {
    readonly create: Mutation<{ workspaceId: string }, { token: string }>;
    readonly sendEmail: Action<{ workspaceId: string; email: string; origin: string }, { token: string }>;
    readonly list: Query<{ workspaceId: string }, FideInvite[]>;
    readonly revoke: Mutation<{ workspaceId: string; token: string }>;
    readonly accept: Mutation<{ token: string }, FideWorkspaceRef>;
  };
}

/** Fide workspace, member, and invite functions. Use them with `convex/react` hooks. */
export const fideApi: FideApi = {
  workspaces: {
    list: makeFunctionReference("workspaces:list"),
    get: makeFunctionReference("workspaces:get"),
    create: makeFunctionReference("workspaces:create"),
    rename: makeFunctionReference("workspaces:rename"),
    updateSlug: makeFunctionReference("workspaces:updateSlug"),
    generateIconUploadUrl: makeFunctionReference("workspaces:generateIconUploadUrl"),
    updateIcon: makeFunctionReference("workspaces:updateIcon"),
  },
  members: {
    list: makeFunctionReference("members:list"),
    remove: makeFunctionReference("members:remove"),
    leave: makeFunctionReference("members:leave"),
  },
  invites: {
    create: makeFunctionReference("invites:create"),
    sendEmail: makeFunctionReference("invites:sendEmail"),
    list: makeFunctionReference("invites:list"),
    revoke: makeFunctionReference("invites:revoke"),
    accept: makeFunctionReference("invites:accept"),
  },
};

/** The backend's own message when it sent one, since those are written for the person reading. */
export function fideErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof ConvexError && typeof cause.data === "string" ? cause.data : fallback;
}
