import { createHash, createHmac } from 'node:crypto'
import type {
  MailAddress,
  MailMessage,
  MailProvider,
  MailSendResult,
} from '#services/types/mail_provider'
import { formatAddress, providerFailure } from '#services/providers/mail/mail_http'

export interface SesSettings {
  region: string
  accessKeyId: string
  secretAccessKey: string
}

interface SignedRequest {
  /** POST when not set */
  method?: string
  host: string
  /** With each segment URI-encoded, as sent */
  path: string
  body: string
  contentType: string
  now: Date
}

const PATH = '/v2/email/outbound-emails'

function sha256Hex(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

/**
 * URI-encodes a path segment the way Signature Version 4 wants it: every character but
 * A-Z a-z 0-9 - _ . ~ is percent-encoded.
 */
export function awsUriEncode(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

/**
 * Signs a request to SES with AWS Signature Version 4.
 * https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html
 *
 * @returns The headers to send with the request, besides content-type and host
 */
export function signSesRequest(
  settings: SesSettings,
  request: SignedRequest
): { 'authorization': string; 'x-amz-date': string } {
  const amzDate = request.now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const day = amzDate.slice(0, 8)
  const scope = `${day}/${settings.region}/ses/aws4_request`
  const signedHeaders = 'content-type;host;x-amz-date'
  const canonicalRequest = [
    request.method ?? 'POST',
    // Services other than S3 encode the (already encoded) path segments a second time
    request.path.split('/').map(awsUriEncode).join('/'),
    '',
    `content-type:${request.contentType}`,
    `host:${request.host}`,
    `x-amz-date:${amzDate}`,
    '',
    signedHeaders,
    sha256Hex(request.body),
  ].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n')

  const dateKey = hmac(`AWS4${settings.secretAccessKey}`, day)
  const signingKey = hmac(hmac(hmac(dateKey, settings.region), 'ses'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  return {
    'authorization':
      `AWS4-HMAC-SHA256 Credential=${settings.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    'x-amz-date': amzDate,
  }
}

/** The type of an SES error, named in a header as `Type` or `Type:details` */
export function sesErrorType(response: Response): string | undefined {
  return response.headers.get('x-amzn-errortype')?.split(':')[0]
}

/** Picks the message of an SES error body, falling back on its type */
export function sesErrorDetail(response: Response) {
  const errorType = sesErrorType(response)
  return (error: Record<string, unknown>) => error.message ?? error.Message ?? errorType
}

/** SES wants a non-ASCII sender name as a MIME encoded-word */
function formatSesAddress(address: MailAddress): string {
  if (address.name && /[^\x20-\x7e]/.test(address.name)) {
    const encoded = Buffer.from(address.name, 'utf8').toString('base64')
    return `=?UTF-8?B?${encoded}?= <${address.email}>`
  }
  return formatAddress(address)
}

/**
 * Amazon SES API v2 SendEmail, signed without the AWS SDK.
 * https://docs.aws.amazon.com/ses/latest/APIReference-V2/API_SendEmail.html
 */
export default class SesProvider implements MailProvider {
  readonly name = 'ses' as const

  constructor(private settings: SesSettings) {}

  async send(message: MailMessage, signal: AbortSignal): Promise<MailSendResult> {
    const host = `email.${this.settings.region}.amazonaws.com`
    const contentType = 'application/json'
    const body = JSON.stringify({
      FromEmailAddress: formatSesAddress(message.from),
      Destination: { ToAddresses: message.to },
      ReplyToAddresses: message.replyTo ? [message.replyTo] : undefined,
      Content: {
        Simple: {
          Subject: { Data: message.subject, Charset: 'UTF-8' },
          Body: {
            Html: { Data: message.html, Charset: 'UTF-8' },
            Text: message.text ? { Data: message.text, Charset: 'UTF-8' } : undefined,
          },
        },
      },
    })
    const signed = signSesRequest(this.settings, {
      host,
      path: PATH,
      body,
      contentType,
      now: new Date(),
    })

    const response = await fetch(`https://${host}${PATH}`, {
      method: 'POST',
      headers: { 'content-type': contentType, ...signed },
      body,
      signal,
    })
    if (!response.ok) {
      return providerFailure(response, sesErrorDetail(response))
    }
    const result = (await response.json()) as { MessageId?: string }
    return { success: true, id: result.MessageId }
  }
}
