/** What is happening to a new photo right now, the wait for the capture lock included. */
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

export function PhotoProgress({ text }: { readonly text: string }) {
  return (
    <View style={styles.progress}>
      <ActivityIndicator accessible={false} />
      <Text accessibilityLiveRegion="polite">{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  progress: { gap: 8, alignItems: 'center' },
});
