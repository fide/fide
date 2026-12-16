import type { ProviderInstanceId } from "@t3tools/contracts";

export interface FideComposerSuggestionsProps {
  suggestingMessage?: boolean;
  canToggleSuggestMessage?: boolean;
  onToggleSuggestMessage?: (() => void) | undefined;
  getModelSuggestOnlyReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
}

export interface FideComposerSuggestionsState {
  readonly isSuggesting: boolean;
  readonly allowAttachments: boolean;
  readonly allowSpeechControls: boolean;
  readonly mainSurfaceClassName: string | undefined;
  readonly placeholder: string | null;
  readonly controlsBarProps: {
    readonly getModelSuggestOnlyReason?: (
      instanceId: ProviderInstanceId,
      model: string,
    ) => string | null;
  };
  readonly footerPrimaryActionsProps: {
    readonly suggestingMessage: boolean;
    readonly canToggleSuggestMessage: boolean;
    readonly onToggleSuggestMessage: (() => void) | undefined;
  };
}

export const FIDE_SUGGEST_SURFACE_CLASS = "border-dashed border-guest/45";
export const FIDE_SUGGEST_PLACEHOLDER = "Suggest a message for the environment owner…";

export function fideComposerSuggestions(
  props: FideComposerSuggestionsProps,
): FideComposerSuggestionsState {
  const isSuggesting = props.suggestingMessage ?? false;
  return {
    isSuggesting,
    allowAttachments: !isSuggesting,
    allowSpeechControls: !isSuggesting,
    mainSurfaceClassName: isSuggesting ? FIDE_SUGGEST_SURFACE_CLASS : undefined,
    placeholder: isSuggesting ? FIDE_SUGGEST_PLACEHOLDER : null,
    controlsBarProps: props.getModelSuggestOnlyReason
      ? { getModelSuggestOnlyReason: props.getModelSuggestOnlyReason }
      : {},
    footerPrimaryActionsProps: {
      suggestingMessage: isSuggesting,
      canToggleSuggestMessage: props.canToggleSuggestMessage ?? false,
      onToggleSuggestMessage: props.onToggleSuggestMessage,
    },
  };
}
