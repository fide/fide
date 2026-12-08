import { SettingsRow } from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";

/**
 * Placeholder for the upcoming Fide mobile apps so Settings does not link to
 * upstream T3 Code's App Store / Google Play listings before Fide mobile ships.
 */
export function FideMobileAppSettingsRow() {
  const searchableSetting = useSearchableSetting();
  return (
    <SettingsRow
      {...searchableSetting("mobile-app")}
      description="Fide for iPhone, iPad, and Android is coming soon."
      control={
        <span className="inline-flex items-center rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
          Coming soon
        </span>
      }
    />
  );
}
