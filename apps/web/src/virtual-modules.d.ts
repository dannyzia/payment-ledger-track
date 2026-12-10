// Ambient types for the modules that `vite.config.ts` generates at build time.
// `clt-apk-size` reads the shipped APK, so the printed download size cannot drift.
declare module 'virtual:apk-size' {
  /** Size of `static/downloads/dp-ledger-track.apk` in bytes. */
  export const APK_BYTES: number;
  /** The same size in decimal MB, one decimal place, e.g. `6.6 MB`. */
  export const APK_SIZE_LABEL: string;
}
