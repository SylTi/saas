import { test } from '@japa/runner'
import sinon from 'sinon'
import env from '#start/env'
import {
  configuredMailProvider,
  createMailProvider,
} from '#services/providers/mail/mail_provider_factory'
import { assertMailSettings, missingMailSettings } from '#services/providers/mail/mail_settings'
import ResendProvider from '#services/providers/mail/resend_provider'
import BrevoProvider from '#services/providers/mail/brevo_provider'
import MailgunProvider from '#services/providers/mail/mailgun_provider'
import PostmarkProvider from '#services/providers/mail/postmark_provider'
import SendGridProvider from '#services/providers/mail/sendgrid_provider'
import SesProvider from '#services/providers/mail/ses_provider'
import SmtpProvider from '#services/providers/mail/smtp_provider'

/** Complete settings of every provider */
const SETTINGS: Record<string, unknown> = {
  RESEND_API_KEY: 're_key',
  BREVO_API_KEY: 'xkeysib-key',
  MAILGUN_API_KEY: 'mg-key',
  MAILGUN_DOMAIN: 'mg.example.com',
  POSTMARK_SERVER_TOKEN: 'pm-token',
  SENDGRID_API_KEY: 'SG.key',
  SES_REGION: 'eu-west-1',
  SES_ACCESS_KEY_ID: 'AKID',
  SES_SECRET_ACCESS_KEY: 'secret',
  SMTP_HOST: 'smtp.example.com',
  MAIL_FROM_ADDRESS: 'noreply@example.com',
}

test.group('Mail provider selection', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  function useEnv(values: Record<string, unknown>) {
    sandbox
      .stub(env, 'get')
      .callsFake(((key: string, defaultValue?: unknown) => values[key] ?? defaultValue) as never)
  }

  test('resend stays the provider when MAIL_PROVIDER is not set', ({ assert }) => {
    useEnv({ RESEND_API_KEY: 're_key' })

    assert.equal(configuredMailProvider(), 'resend')
    assert.instanceOf(createMailProvider(), ResendProvider)
  })

  for (const [name, Provider] of [
    ['resend', ResendProvider],
    ['brevo', BrevoProvider],
    ['mailgun', MailgunProvider],
    ['postmark', PostmarkProvider],
    ['sendgrid', SendGridProvider],
    ['ses', SesProvider],
    ['smtp', SmtpProvider],
  ] as const) {
    test(`MAIL_PROVIDER=${name} creates the ${name} provider`, ({ assert }) => {
      useEnv({ ...SETTINGS, MAIL_PROVIDER: name })

      const provider = createMailProvider()

      assert.instanceOf(provider, Provider)
      assert.equal(provider?.name, name)
    })
  }

  test('MAIL_PROVIDER=log logs mails without the not-configured warning', ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'log' })
    const warn = sandbox.stub(console, 'warn')

    assert.isNull(createMailProvider())
    assert.isTrue(warn.notCalled)
  })

  test('optional settings get their defaults', ({ assert }) => {
    useEnv(SETTINGS)

    assert.deepEqual(createMailProvider('mailgun')!['settings' as never], {
      apiKey: 'mg-key',
      domain: 'mg.example.com',
      region: 'us',
    })
    assert.deepEqual(createMailProvider('postmark')!['settings' as never], {
      serverToken: 'pm-token',
      messageStream: 'outbound',
    })
  })

  test('a provider without its credentials falls back to the console, naming what is missing', ({
    assert,
  }) => {
    useEnv({ MAIL_PROVIDER: 'mailgun', MAILGUN_API_KEY: 'mg-key' })
    const warn = sandbox.stub(console, 'warn')

    assert.isNull(createMailProvider())
    assert.include(String(warn.firstCall.args[0]), 'Mail provider "mailgun" is not configured')
    assert.include(String(warn.firstCall.args[0]), 'MAILGUN_DOMAIN')
    assert.notInclude(String(warn.firstCall.args[0]), 'mg-key')
  })
})

test.group('Mail settings check at startup', () => {
  const FROM = 'noreply@example.com'
  const read = (values: Record<string, unknown>) => (key: string) => values[key]

  test('lists the missing required variables of a provider', ({ assert }) => {
    assert.deepEqual(
      missingMailSettings('ses', read({ SES_REGION: 'eu-west-1', SES_ACCESS_KEY_ID: '' })),
      ['SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY']
    )
    assert.deepEqual(missingMailSettings('ses', read(SETTINGS)), [])
  })

  test('production refuses a provider without credentials, without printing values', ({
    assert,
  }) => {
    assert.throws(
      () => assertMailSettings('production', 'resend', read({})),
      /MAIL_PROVIDER is "resend" but RESEND_API_KEY, MAIL_FROM_ADDRESS are not set\. .*MAIL_PROVIDER=log/
    )
    assert.throws(
      () =>
        assertMailSettings(
          'production',
          'mailgun',
          read({ MAILGUN_API_KEY: 'mg-secret', MAIL_FROM_ADDRESS: FROM })
        ),
      /MAIL_PROVIDER is "mailgun" but MAILGUN_DOMAIN is not set/
    )
    try {
      assertMailSettings(
        'production',
        'mailgun',
        read({ MAILGUN_API_KEY: 'mg-secret', MAIL_FROM_ADDRESS: FROM })
      )
    } catch (error) {
      assert.notInclude((error as Error).message, 'mg-secret')
    }
    assert.throws(
      () =>
        assertMailSettings(
          'production',
          'ses',
          read({ SES_REGION: 'eu-west-1', MAIL_FROM_ADDRESS: FROM })
        ),
      /SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY are not set/
    )
  })

  test('production refuses a provider without a sender address', ({ assert }) => {
    assert.throws(
      () =>
        assertMailSettings('production', 'resend', read({ ...SETTINGS, MAIL_FROM_ADDRESS: '' })),
      /MAIL_PROVIDER is "resend" but MAIL_FROM_ADDRESS is not set/
    )
  })

  test('production with MAIL_PROVIDER=log starts and warns that mails are not sent', ({
    assert,
  }) => {
    const warn = sinon.spy()
    assert.doesNotThrow(() => assertMailSettings('production', 'log', read({}), warn))
    assert.isTrue(warn.calledOnce)
    assert.include(String(warn.firstCall.args[0]), 'never sent')
  })

  test('production starts when the provider has its credentials', ({ assert }) => {
    for (const provider of [
      'resend',
      'brevo',
      'mailgun',
      'postmark',
      'sendgrid',
      'ses',
      'smtp',
    ] as const) {
      assert.doesNotThrow(() => assertMailSettings('production', provider, read(SETTINGS)))
    }
  })

  test('development and test keep the console fallback', ({ assert }) => {
    for (const nodeEnv of ['development', 'test']) {
      assert.doesNotThrow(() => assertMailSettings(nodeEnv, 'resend', read({})))
      assert.doesNotThrow(() => assertMailSettings(nodeEnv, 'smtp', read({})))
    }
  })
})
