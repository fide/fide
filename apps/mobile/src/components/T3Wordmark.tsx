import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  return (
    <Svg accessibilityLabel="Fide" height={props.height} width={props.height} viewBox="0 0 110 110">
      <ThemedPath
        d="M13 0A13 13 0 0 1 26 13V97A13 13 0 0 1 0 97V13A13 13 0 0 1 13 0ZM55 0H97A13 13 0 0 1 97 26H55A13 13 0 0 1 55 0ZM55 42A13 13 0 1 1 55 68A13 13 0 1 1 55 42Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
