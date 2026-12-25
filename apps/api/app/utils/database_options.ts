/** Raw environment value, or the boolean the env schema casts it to */
type EnvFlag = string | boolean | undefined

export interface DatabaseCredentials {
  user: string
  password: string | undefined
}

export interface DatabaseTlsOptions {
  rejectUnauthorized: true
  ca?: string
}

export function isEnabled(flag: EnvFlag): boolean {
  return flag === true || flag === 'true' || flag === '1'
}

/**
 * Role the API connects as: DB_APP_USER when DB_ENFORCE_RLS is on, otherwise DB_USER.
 *
 * DB_APP_USER alone changes nothing: deployments may have it set from the time it was
 * documented but unused, and their role may lack the grants it needs.
 */
export function resolveRuntimeCredentials(
  enforceRls: EnvFlag,
  owner: DatabaseCredentials,
  runtime: { user: string | undefined; password: string | undefined }
): DatabaseCredentials {
  if (!isEnabled(enforceRls)) {
    return owner
  }
  if (!runtime.user) {
    throw new Error('DB_ENFORCE_RLS is enabled but DB_APP_USER is not set')
  }
  return { user: runtime.user, password: runtime.password }
}

/**
 * TLS options for the `pg` driver. The server certificate is always verified.
 *
 * Returns undefined when nothing is configured, which leaves the decision to the driver
 * (plaintext, or the PGSSLMODE environment variable).
 */
export function resolveTlsOptions(
  ssl: EnvFlag,
  ca: string | undefined
): DatabaseTlsOptions | false | undefined {
  if (ssl === undefined && !ca) {
    return undefined
  }
  if (ssl !== undefined && !isEnabled(ssl)) {
    return false
  }
  // A PEM certificate written on one line in a .env file has escaped line breaks
  return { rejectUnauthorized: true, ...(ca ? { ca: ca.replaceAll('\\n', '\n') } : {}) }
}
