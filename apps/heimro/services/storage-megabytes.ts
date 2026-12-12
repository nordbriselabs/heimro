/**
 * How the storage messages name free storage: in decimal megabytes (as the device's storage
 * settings show them), rounded up, so the user never frees a little too little. The texts say
 * "mindestens", because the byte counts home-core reports are estimates or lower bounds.
 */

const BYTES_PER_MEGABYTE = 1_000_000;

/** `bytes` in whole megabytes, rounded up; format the result with `format.number`. */
export function megabytesRoundedUp(bytes: number): number {
  return Math.ceil(bytes / BYTES_PER_MEGABYTE);
}
