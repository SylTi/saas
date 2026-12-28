/**
 * Lead Capture Plugin - Client Entrypoint
 *
 * Default export: the leads page of the admin area, at /apps/lead-capture (admins only, from
 * the manifest's accessControl).
 */
'use client'

import { LeadsAdminPage } from './client/admin-page'
import { translations } from './translations'

export { translations }

export default function LeadCapturePluginApp(): React.ReactElement {
  return <LeadsAdminPage />
}
