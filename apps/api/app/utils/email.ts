import vine from '@vinejs/vine'

/**
 * Yahoo is excluded from sub-address removal: the part before "-" is not the
 * owner's address, so "a-b@yahoo.com" and "a@yahoo.com" can be two people.
 */
const canonicalEmailValidator = vine.compile(
  vine.object({
    email: vine.string().trim().normalizeEmail({ yahoo_remove_subaddress: false }),
  })
)

/**
 * The form in which account emails are stored and compared.
 *
 * Every sign-up and sign-in path must go through this function, otherwise one
 * mailbox can end up with two accounts.
 *
 * The normalizer returns `false` for an address with nothing left once its tag is
 * removed, such as "+tag@gmail.com". Such an address only gets lowercased.
 */
export async function canonicalizeEmail(email: string): Promise<string> {
  const { email: canonical } = await canonicalEmailValidator.validate({ email })
  return canonical || email.trim().toLowerCase()
}

const PLACEHOLDER_DOMAIN = '@oauth.local'

/**
 * Address stored for an account whose provider gave no verified email. No email reaches it.
 */
export function placeholderEmail(provider: string, providerUserId: string): string {
  return `${provider}_${providerUserId}${PLACEHOLDER_DOMAIN}`
}

export function isPlaceholderEmail(email: string): boolean {
  return email.toLowerCase().endsWith(PLACEHOLDER_DOMAIN)
}

/**
 * Stored forms an address can have, most relevant first. Accounts created through
 * a provider used to keep the address exactly as the provider returned it.
 */
export async function getEmailLookupCandidates(email: string): Promise<string[]> {
  const trimmed = email.trim()
  return [...new Set([await canonicalizeEmail(email), trimmed.toLowerCase(), trimmed])]
}

/**
 * Whether two addresses reach the same mailbox, so belong to the same person.
 */
export async function isSameEmail(first: string, second: string): Promise<boolean> {
  return (await canonicalizeEmail(first)) === (await canonicalizeEmail(second))
}
