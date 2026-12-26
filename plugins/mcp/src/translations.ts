import type { PluginTranslations } from '@saas/plugins-core'

const MCP_EN_CATALOG = {
  'connect.loading': 'Loading…',
  'connect.title': 'Connect {client}',
  'connect.subtitle': '{client} asks to use your account.',
  'connect.redirectNotice': 'You will then go back to {origin}.',
  'connect.redirectNoticeApp': 'You will then go back to the app that opens {scheme}: links.',
  'connect.publishedBy': 'Its details are published by {host}.',
  'connect.workspace': 'Workspace',
  'connect.permissions': 'What {client} may do',
  'connect.required': 'Required',
  'connect.approve': 'Allow',
  'connect.approving': 'Connecting…',
  'connect.deny': 'Deny',
  'connect.manageLater': 'You can disconnect it at any time from the connected assistants page.',
  'connect.errorTitle': 'This connection request cannot be used',
  'connect.unknownClient':
    'The assistant is unknown, or the address it wants to return to is not registered.',
  'connect.invalidRequest': 'The assistant sent an invalid request: {reason}',
  'connect.backToClient': 'Back to the assistant',
  'connect.noWorkspace': 'You are not a member of any workspace.',
  'connect.noPermission': 'Choose at least one permission.',
  'connect.disabled': 'AI assistants are not enabled for this workspace.',
  'connect.failed': 'The connection failed. Try again.',
  'assistants.title': 'Connected assistants',
  'assistants.subtitle': 'AI assistants that can use your account in this workspace.',
  'assistants.loading': 'Loading…',
  'assistants.empty': 'No assistant is connected.',
  'assistants.connectedOn': 'Connected on {date}',
  'assistants.lastUsed': 'Last used on {date}',
  'assistants.disconnect': 'Disconnect',
  'assistants.disconnectTitle': 'Disconnect {client}?',
  'assistants.disconnectDescription':
    '{client} loses access to your account in this workspace. You can connect it again later.',
  'assistants.cancel': 'Cancel',
  'assistants.disconnecting': 'Disconnecting…',
  'assistants.disconnected': '{client} is disconnected',
  'assistants.disconnectError': 'Unable to disconnect the assistant',
  'assistants.loadError': 'Unable to load the connected assistants',
  'assistants.unavailable': 'AI assistants are not enabled for this workspace.',
} as const

type McpTranslationKey = keyof typeof MCP_EN_CATALOG
type McpTranslationValues = Record<string, string | number>

export const translations: PluginTranslations = {
  en: MCP_EN_CATALOG,
  fr: {
    'connect.loading': 'Chargement…',
    'connect.title': 'Connecter {client}',
    'connect.subtitle': '{client} demande à utiliser votre compte.',
    'connect.redirectNotice': 'Vous reviendrez ensuite sur {origin}.',
    'connect.redirectNoticeApp':
      "Vous reviendrez ensuite dans l'application qui ouvre les liens {scheme}:.",
    'connect.publishedBy': 'Ses informations sont publiées par {host}.',
    'connect.workspace': 'Espace de travail',
    'connect.permissions': 'Ce que {client} pourra faire',
    'connect.required': 'Obligatoire',
    'connect.approve': 'Autoriser',
    'connect.approving': 'Connexion…',
    'connect.deny': 'Refuser',
    'connect.manageLater':
      'Vous pourrez le déconnecter à tout moment depuis la page des assistants connectés.',
    'connect.errorTitle': 'Cette demande de connexion est inutilisable',
    'connect.unknownClient':
      "L'assistant est inconnu, ou l'adresse où il veut revenir n'est pas enregistrée.",
    'connect.invalidRequest': "L'assistant a envoyé une demande invalide : {reason}",
    'connect.backToClient': "Retour à l'assistant",
    'connect.noWorkspace': "Vous n'êtes membre d'aucun espace de travail.",
    'connect.noPermission': 'Choisissez au moins une autorisation.',
    'connect.disabled': 'Les assistants IA ne sont pas activés pour cet espace de travail.',
    'connect.failed': 'La connexion a échoué. Réessayez.',
    'assistants.title': 'Assistants connectés',
    'assistants.subtitle': 'Les assistants IA qui peuvent utiliser votre compte dans cet espace.',
    'assistants.loading': 'Chargement…',
    'assistants.empty': "Aucun assistant n'est connecté.",
    'assistants.connectedOn': 'Connecté le {date}',
    'assistants.lastUsed': 'Utilisé pour la dernière fois le {date}',
    'assistants.disconnect': 'Déconnecter',
    'assistants.disconnectTitle': 'Déconnecter {client} ?',
    'assistants.disconnectDescription':
      "{client} perd l'accès à votre compte dans cet espace. Vous pourrez le connecter à nouveau.",
    'assistants.cancel': 'Annuler',
    'assistants.disconnecting': 'Déconnexion…',
    'assistants.disconnected': '{client} est déconnecté',
    'assistants.disconnectError': "Impossible de déconnecter l'assistant",
    'assistants.loadError': 'Impossible de charger les assistants connectés',
    'assistants.unavailable': 'Les assistants IA ne sont pas activés pour cet espace de travail.',
  },
}

export type { McpTranslationKey, McpTranslationValues }
