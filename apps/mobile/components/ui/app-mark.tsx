import { Image, StyleSheet } from "react-native";
import appMark from "../../assets/app-mark.png";
import { native, useThemedStyles } from "../../lib/native/native";

const DEFAULT_MARK = 60;

/** The app icon as the home screen shows it, for the login hero and about footer. */
export function AppMark({ size = DEFAULT_MARK }: { size?: number }) {
  const styles = useThemedStyles(createAppMarkStyles);
  return (
    <Image
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      source={appMark}
      style={[
        styles.icon,
        size !== DEFAULT_MARK && {
          width: size,
          height: size,
          borderRadius: size * 0.225,
        },
      ]}
    />
  );
}

function createAppMarkStyles() {
  return StyleSheet.create({
    icon: {
      width: DEFAULT_MARK,
      height: DEFAULT_MARK,
      // The iOS icon mask: about 22% corners on the continuous curve.
      borderRadius: DEFAULT_MARK * 0.225,
      borderCurve: "continuous",
      // Keeps the icon's dark edge from melting into a dark page.
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: native.separator,
      overflow: "hidden",
      alignSelf: "center",
    },
  });
}
