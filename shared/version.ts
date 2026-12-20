/** The release players see, "0.14" for package version 0.14.0 and "0.32.1" for a patch. Kept in step with package.json by a test. */
export const appVersion = '0.32.3'

/** "0.7.0" → "0.07", "0.12.0" → "0.12", "0.32.1" → "0.32.1". */
export function releaseName(packageVersion: string) {
  const [major, minor, patch] = packageVersion.split('.').map(Number)
  return `${major}.${String(minor).padStart(2, '0')}${patch ? '.' + patch : ''}`
}
