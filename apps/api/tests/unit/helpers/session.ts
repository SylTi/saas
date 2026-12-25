/** What the session holds for user 7, signed in this many seconds ago */
export function sessionIdentifier(ageInSeconds = 0, version = 2): string {
  return `7.${version}.${Math.floor(Date.now() / 1000) - ageInSeconds}`
}
