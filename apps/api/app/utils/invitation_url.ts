/**
 * Link an invitee opens to review and accept a workspace invitation.
 */
export function buildInvitationUrl(frontendUrl: string, token: string): string {
  return `${frontendUrl}/tenant/invite?token=${encodeURIComponent(token)}`
}
