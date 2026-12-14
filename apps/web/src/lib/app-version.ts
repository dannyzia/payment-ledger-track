/**
 * Phase 0 of the student-fees plan: the app knows which build it is, so an installed
 * APK can tell its user that a newer one exists (SA-CFG-04).
 *
 * The APK is installed by hand; there is no store to push an update. Bump
 * `APP_VERSION` when you build a new APK and copy it into `static/downloads/`, then
 * publish the same number from the super-admin release screen.
 */
export const APP_VERSION = '1.0.2';
export const APP_VERSION_LABEL = `v${APP_VERSION} Production`;

/** One published release, as `GET /api/v1/app/version` returns it. */
export interface PublishedRelease {
  latestVersion: string;
  minimumVersion: string;
  downloadUrl: string;
  notes: string | null;
}

/**
 * What this install should do about the published release:
 *  - `current`   — nothing to show;
 *  - `available` — a newer build exists; the notice can be dismissed for that version;
 *  - `required`  — this build is below the supported floor; the notice stays.
 */
export type UpdateState = 'current' | 'available' | 'required';

/** `1.2.3` → `[1, 2, 3]`; anything else → `null`. */
export function parseVersion(version: string): [number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Numeric part-by-part order, not a string sort: `1.0.10` is newer than `1.0.9`.
 * Returns a negative number when `a` is older, 0 when equal, positive when newer.
 * A version that does not parse counts as older than any version that does.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left && !right) return 0;
  if (!left) return -1;
  if (!right) return 1;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/** The notice state for this build against the published release. */
export function updateState(appVersion: string, release: PublishedRelease): UpdateState {
  if (compareVersions(appVersion, release.minimumVersion) < 0) return 'required';
  if (compareVersions(appVersion, release.latestVersion) < 0) return 'available';
  return 'current';
}
