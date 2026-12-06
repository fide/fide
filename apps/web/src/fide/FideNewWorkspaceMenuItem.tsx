import { PlusIcon } from "lucide-react";

import { MenuItem } from "~/components/ui/menu";

export function FideNewWorkspaceMenuItem({
  label = "New workspace…",
  disabled = false,
  onSelect,
}: {
  readonly label?: string;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <MenuItem disabled={disabled} onClick={onSelect}>
      <PlusIcon />
      <span>{label}</span>
    </MenuItem>
  );
}
