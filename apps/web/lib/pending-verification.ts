const STORAGE_KEY = 'pending-email-verification'

/**
 * Email verification token of a visitor who has to sign in first.
 *
 * Kept in this tab instead of the return path: a path travels through the login page and
 * the sign-in providers' redirects, and ends up in server logs and the browser history.
 *
 * Storage can be blocked. The visitor then has to open the link again once signed in.
 */
export const pendingVerification = {
  store(token: string): void {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, token)
    } catch {
      // Blocked, see above
    }
  },

  read(): string | null {
    try {
      return window.sessionStorage.getItem(STORAGE_KEY)
    } catch {
      return null // Blocked, or rendered on the server
    }
  },

  clear(): void {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      // Blocked, see above
    }
  },
}
