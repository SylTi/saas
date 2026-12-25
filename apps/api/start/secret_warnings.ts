/**
 * Secret warnings
 *
 * Reports at startup the secrets a production server replaces with a fallback.
 */

import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import { findSecretWarnings } from '#utils/env_rules'

if (app.inProduction) {
  const warnings = findSecretWarnings({
    appKey: env.get('APP_KEY'),
    userCookieSecret: env.get('USER_COOKIE_SECRET'),
    encryptionMasterKey: env.get('ENCRYPTION_MASTER_KEY'),
  })

  for (const warning of warnings) {
    logger.warn(warning)
  }
}
