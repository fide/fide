import {
  UserProfileAccountPanel,
  UserProfileProvider,
  UserProfileSecurityPanel,
} from "@clerk/ui/experimental";

export default function ClerkProfile({ security = false }: { readonly security?: boolean }) {
  return (
    <UserProfileProvider>
      {security ? <UserProfileSecurityPanel /> : <UserProfileAccountPanel />}
    </UserProfileProvider>
  );
}
