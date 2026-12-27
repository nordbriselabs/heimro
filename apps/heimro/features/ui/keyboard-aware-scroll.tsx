/**
 * A scrolling form kept clear of the keyboard, so its last button stays reachable. iOS: the
 * ScrollView insets its content by the keyboard itself (`automaticallyAdjustKeyboardInsets`).
 * Android: the window does not shrink for the keyboard (edge-to-edge), so a `KeyboardAvoidingView`
 * pads the form; its offset is the header's height, as it measures itself from below the header
 * (Expo docs, "Keyboard handling"). Without a header, as in tests, the offset is 0.
 */
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { useContext, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from 'react-native';

/** Test IDs of the two views. */
export const KEYBOARD_AVOIDING_TEST_ID = 'keyboard-avoiding';
export const FORM_SCROLL_TEST_ID = 'form-scroll';

/** The fields and buttons of a form, one below the other. */
export function KeyboardAwareScroll({ children }: { readonly children: ReactNode }) {
  const headerHeight = useContext(HeaderHeightContext) ?? 0;
  const isIos = Platform.OS === 'ios';
  return (
    <KeyboardAvoidingView
      testID={KEYBOARD_AVOIDING_TEST_ID}
      style={styles.keyboard}
      behavior={isIos ? undefined : 'padding'}
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView
        testID={FORM_SCROLL_TEST_ID}
        style={styles.scroll}
        contentContainerStyle={styles.form}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        // `interactive` exists on iOS only; Android hides the keyboard when the form is dragged.
        keyboardDismissMode={isIos ? 'interactive' : 'on-drag'}
      >
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the form takes the full width.
  keyboard: { alignSelf: 'stretch', flex: 1 },
  scroll: { flex: 1 },
  form: { gap: 20 },
});
