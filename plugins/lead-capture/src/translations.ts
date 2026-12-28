import type { PluginTranslations } from '@saas/plugins-core'

const LEAD_CAPTURE_EN_CATALOG = {
  'nav.section': 'Marketing',
  'nav.leads': 'Leads',
  'admin.title': 'Leads',
  'admin.subtitle': 'Emails collected on the public pages.',
  'admin.search': 'Search by email or source',
  'admin.filterAll': 'All leads',
  'admin.filterToDelete': 'To delete',
  'admin.toDeleteCount': '{count} to delete',
  'admin.retentionHint':
    'Leads without contact for more than {days} days are flagged to delete. Nothing is deleted automatically.',
  'admin.export': 'Export CSV',
  'admin.exportError': 'Unable to export the leads',
  'admin.loading': 'Loading…',
  'admin.loadError': 'Unable to load the leads',
  'admin.empty': 'No lead.',
  'admin.email': 'Email',
  'admin.source': 'Source',
  'admin.notice': 'Notice shown',
  'admin.firstSeen': 'First seen',
  'admin.lastSeen': 'Last seen',
  'admin.status': 'Status',
  'admin.subscribed': 'Subscribed',
  'admin.unsubscribed': 'Unsubscribed on {date}',
  'admin.toDelete': 'To delete',
  'admin.delete': 'Delete',
  'admin.deleteTitle': 'Delete {email}?',
  'admin.deleteDescription':
    'The lead is erased for good, with the notice it saw and its data. Use it for erasure requests.',
  'admin.cancel': 'Cancel',
  'admin.deleting': 'Deleting…',
  'admin.deleted': '{email} is deleted',
  'admin.deleteError': 'Unable to delete the lead',
  'admin.previous': 'Previous',
  'admin.next': 'Next',
  'admin.pageOf': 'Page {page} of {pages}',
  'unsubscribe.title': 'Unsubscribed',
  'unsubscribe.done': 'You are unsubscribed. You will not receive these emails any more.',
  'unsubscribe.invalidTitle': 'Invalid link',
  'unsubscribe.invalid': 'This unsubscribe link is invalid. Copy the whole link from the email.',
} as const

export type LeadCaptureTranslationKey = keyof typeof LEAD_CAPTURE_EN_CATALOG
export type LeadCaptureTranslationValues = Record<string, string | number>

const LEAD_CAPTURE_FR_CATALOG: Record<LeadCaptureTranslationKey, string> = {
  'nav.section': 'Marketing',
  'nav.leads': 'Prospects',
  'admin.title': 'Prospects',
  'admin.subtitle': 'Les emails collectés sur les pages publiques.',
  'admin.search': 'Rechercher par email ou source',
  'admin.filterAll': 'Tous les prospects',
  'admin.filterToDelete': 'À supprimer',
  'admin.toDeleteCount': '{count} à supprimer',
  'admin.retentionHint':
    'Les prospects sans contact depuis plus de {days} jours sont signalés à supprimer. Rien n’est supprimé automatiquement.',
  'admin.export': 'Exporter en CSV',
  'admin.exportError': 'Impossible d’exporter les prospects',
  'admin.loading': 'Chargement…',
  'admin.loadError': 'Impossible de charger les prospects',
  'admin.empty': 'Aucun prospect.',
  'admin.email': 'Email',
  'admin.source': 'Source',
  'admin.notice': 'Mention affichée',
  'admin.firstSeen': 'Premier contact',
  'admin.lastSeen': 'Dernier contact',
  'admin.status': 'Statut',
  'admin.subscribed': 'Inscrit',
  'admin.unsubscribed': 'Désinscrit le {date}',
  'admin.toDelete': 'À supprimer',
  'admin.delete': 'Supprimer',
  'admin.deleteTitle': 'Supprimer {email} ?',
  'admin.deleteDescription':
    'Le prospect est effacé définitivement, avec la mention qu’il a vue et ses données. À utiliser pour les demandes d’effacement.',
  'admin.cancel': 'Annuler',
  'admin.deleting': 'Suppression…',
  'admin.deleted': '{email} est supprimé',
  'admin.deleteError': 'Impossible de supprimer le prospect',
  'admin.previous': 'Précédent',
  'admin.next': 'Suivant',
  'admin.pageOf': 'Page {page} sur {pages}',
  'unsubscribe.title': 'Désinscription confirmée',
  'unsubscribe.done': 'Vous êtes désinscrit. Vous ne recevrez plus ces emails.',
  'unsubscribe.invalidTitle': 'Lien invalide',
  'unsubscribe.invalid':
    'Ce lien de désinscription est invalide. Copiez le lien complet depuis l’email.',
}

export const translations: PluginTranslations = {
  en: LEAD_CAPTURE_EN_CATALOG,
  fr: LEAD_CAPTURE_FR_CATALOG,
}
