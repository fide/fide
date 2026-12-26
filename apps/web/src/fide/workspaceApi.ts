import { type FunctionReference, makeFunctionReference } from "convex/server";
import type { WorkspaceIcon } from "./WorkspaceAvatar";
import { ConvexError, type GenericId } from "convex/values";

export type FideWorkspaceRole = "owner" | "admin" | "member";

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
  readonly id: GenericId<"workspaceInvites">;
  readonly email: string;
  readonly token: string;
  readonly createdByUserId: string;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export type FideWorkspaceProjectKind = "repository" | "local";

export interface FideWorkspaceProject {
  readonly workspacePublicId: string;
  readonly projectKey: string;
  readonly kind: FideWorkspaceProjectKind;
  readonly label: string;
  readonly addedAt: number;
}

export type FideAcceptInviteResult =
  | { readonly status: "accepted"; readonly publicId: string; readonly slug: string }
  | {
      readonly status: "verification_required";
      readonly workspaceName: string;
      readonly invitedEmail: string;
    }
  | { readonly status: "invalid_code"; readonly message: string };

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
  readonly auth: {
    readonly linkedSocialProviders: Query<Record<string, never>, ("github" | "google" | "apple")[]>;
  };
  readonly workspaces: {
    readonly list: Query<Record<string, never>, FideWorkspace[]>;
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
    readonly setMemberRole: Mutation<{
      workspaceId: string;
      userId: string;
      role: "admin" | "member";
    }>;
    readonly leave: Mutation<{ workspaceId: string }>;
  };
  readonly invites: {
    readonly sendEmail: Action<
      { workspaceId: string; email: string; origin: string },
      { inviteId: GenericId<"workspaceInvites">; expiresAt: number }
    >;
    readonly list: Query<{ workspaceId: string }, FideInvite[]>;
    readonly revoke: Mutation<{ workspaceId: string; inviteId: GenericId<"workspaceInvites"> }>;
    readonly requestVerification: Action<{ token: string }, { invitedEmail: string }>;
    readonly accept: Mutation<{ token: string; verificationCode?: string }, FideAcceptInviteResult>;
  };
  readonly workspaceProjects: {
    readonly listForUser: Query<Record<string, never>, FideWorkspaceProject[]>;
    readonly add: Mutation<{
      workspacePublicId: string;
      projectKey: string;
      kind: FideWorkspaceProjectKind;
      label: string;
    }>;
    readonly remove: Mutation<{ workspacePublicId: string; projectKey: string }>;
    readonly rekey: Mutation<
      {
        fromProjectKey: string;
        toProjectKey: string;
        toKind: FideWorkspaceProjectKind;
        label?: string;
      },
      { moved: number; merged: number }
    >;
  };
}

/** Fide workspace, member, and invite functions. Use them with `convex/react` hooks. */
export const fideApi: FideApi = {
  auth: { linkedSocialProviders: makeFunctionReference("auth:linkedSocialProviders") },
  workspaces: {
    list: makeFunctionReference("workspaces:list"),
    create: makeFunctionReference("workspaces:create"),
    rename: makeFunctionReference("workspaces:rename"),
    updateSlug: makeFunctionReference("workspaces:updateSlug"),
    generateIconUploadUrl: makeFunctionReference("workspaces:generateIconUploadUrl"),
    updateIcon: makeFunctionReference("workspaces:updateIcon"),
  },
  members: {
    list: makeFunctionReference("members:list"),
    remove: makeFunctionReference("members:remove"),
    setMemberRole: makeFunctionReference("members:setMemberRole"),
    leave: makeFunctionReference("members:leave"),
  },
  invites: {
    sendEmail: makeFunctionReference("invites:sendEmail"),
    list: makeFunctionReference("invites:list"),
    revoke: makeFunctionReference("invites:revoke"),
    requestVerification: makeFunctionReference("invites:requestVerification"),
    accept: makeFunctionReference("invites:accept"),
  },
  workspaceProjects: {
    listForUser: makeFunctionReference("workspaceProjects:listForUser"),
    add: makeFunctionReference("workspaceProjects:add"),
    remove: makeFunctionReference("workspaceProjects:remove"),
    rekey: makeFunctionReference("workspaceProjects:rekey"),
  },
};

/** The backend's own message when it sent one, since those are written for the person reading. */
export function fideErrorMessage(cause: unknown, fallback: string): string {
  return cause instanceof ConvexError && typeof cause.data === "string" ? cause.data : fallback;
}
