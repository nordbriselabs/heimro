/** A processed photo before it is saved, shown from memory: it is in no file yet. */
import { useMemo, useState } from 'react';
import { Image, StyleSheet, Text } from 'react-native';

import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import { jpegDataUri } from '../documents/jpeg-data-uri';

/** Props of `PhotoPreview`. */
export interface PhotoPreviewProps {
  readonly photo: VerifiedJpeg;
  /** What a screen reader says for the picture. */
  readonly label: string;
  /** Shown in place of a picture that cannot be drawn. */
  readonly failedText: string;
}

export function PhotoPreview({ photo, label, failedText }: PhotoPreviewProps) {
  const uri = useMemo(() => jpegDataUri(photo), [photo]);
  const [failed, setFailed] = useState(false);
  if (failed) return <Text>{failedText}</Text>;
  return (
    <Image
      source={{ uri }}
      style={styles.preview}
      resizeMode="contain"
      // Android: decodes only as many pixels as the preview needs.
      resizeMethod="resize"
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      accessibilityIgnoresInvertColors
      // The event can hold the URI, and with it the photo, so it goes nowhere.
      onError={() => setFailed(true)}
    />
  );
}

const styles = StyleSheet.create({
  preview: { alignSelf: 'stretch', height: 240, borderRadius: 8, backgroundColor: '#ECEEF1' },
});
