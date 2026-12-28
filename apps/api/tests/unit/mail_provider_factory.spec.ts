import { test } from '@japa/runner'
import sinon from 'sinon'
import env from '#start/env'
import {
  configuredMailProvider,
  createMailContactsProvider,
  createMailProvider,
} from '#services/providers/mail/mail_provider_factory'
import {
  assertMailSettings,
  contactsUnavailableReason,
  missingMailSettings,
} from '#services/providers/mail/mail_settings'
import ResendProvider from '#services/providers/mail/resend_provider'
import BrevoProvider from '#services/providers/mail/brevo_provider'
import MailgunProvider from '#services/providers/mail/mailgun_provider'
import PostmarkProvider from '#services/providers/mail/postmark_provider'
import SendGridProvider from '#services/providers/mail/sendgrid_provider'
import SesProvider from '#services/providers/mail/ses_provider'
import SmtpProvider from '#services/providers/mail/smtp_provider'
import BrevoContacts from '#services/providers/mail/brevo_contacts'
import MailgunContacts from '#services/providers/mail/mailgun_contacts'
import ResendContacts from '#services/providers/mail/resend_contacts'
import SendGridContacts from '#services/providers/mail/sendgrid_contacts'
import SesContacts from '#services/providers/mail/ses_contacts'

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

/** The list setting of every provider that has a list API */
const LISTS: Record<string, unknown> = {
  RESEND_SEGMENT_ID: 'segment-1',
  BREVO_LIST_ID: 7,
  MAILGUN_LIST_ADDRESS: 'news@mg.example.com',
  SENDGRID_LIST_ID: 'list-uuid',
  SENDGRID_UNSUBSCRIBE_GROUP_ID: 42,
  SES_CONTACT_LIST_NAME: 'Newsletter',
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

test.group('Mail contacts provider selection', (group) => {
  const sandbox = sinon.createSandbox()

  group.each.teardown(() => {
    sandbox.restore()
  })

  function useEnv(values: Record<string, unknown>) {
    sandbox
      .stub(env, 'get')
      .callsFake(((key: string, defaultValue?: unknown) => values[key] ?? defaultValue) as never)
  }

  for (const [name, Contacts] of [
    ['resend', ResendContacts],
    ['brevo', BrevoContacts],
    ['mailgun', MailgunContacts],
    ['sendgrid', SendGridContacts],
    ['ses', SesContacts],
  ] as const) {
    test(`MAIL_PROVIDER=${name} with its list setting manages contacts`, ({ assert }) => {
      useEnv({ ...SETTINGS, ...LISTS, MAIL_PROVIDER: name })

      const contacts = createMailContactsProvider()

      assert.isTrue(contacts.available)
      assert.instanceOf(contacts.available && contacts.provider, Contacts)
    })
  }

  test('the list and region settings reach the provider', ({ assert }) => {
    useEnv({ ...SETTINGS, ...LISTS, MAILGUN_REGION: 'eu' })

    const mailgun = createMailContactsProvider('mailgun')
    const brevo = createMailContactsProvider('brevo')

    assert.deepEqual(mailgun.available && mailgun.provider!['settings' as never], {
      apiKey: 'mg-key',
      listAddress: 'news@mg.example.com',
      region: 'eu',
    })
    assert.equal(brevo.available && brevo.provider!['listId' as never], 7)
    const sendgrid = createMailContactsProvider('sendgrid')
    assert.deepEqual(sendgrid.available && sendgrid.provider!['settings' as never], {
      apiKey: 'SG.key',
      listId: 'list-uuid',
      unsubscribeGroupId: 42,
    })
  })

  test('MAIL_PROVIDER=log manages contacts by logging them', ({ assert }) => {
    useEnv({ MAIL_PROVIDER: 'log' })

    assert.deepEqual(createMailContactsProvider(), { available: true, provider: null })
  })

  test('postmark and smtp have no list API', ({ assert }) => {
    useEnv({ ...SETTINGS, ...LISTS })

    assert.deepEqual(createMailContactsProvider('postmark'), {
      available: false,
      unavailable: 'MAIL_PROVIDER "postmark" has no contact list API',
    })
    assert.deepEqual(createMailContactsProvider('smtp'), {
      available: false,
      unavailable: 'MAIL_PROVIDER "smtp" has no contact list API',
    })
  })

  test('a missing list or credential makes contacts unavailable, naming it', ({ assert }) => {
    const read = (values: Record<string, unknown>) => (key: string) => values[key]

    assert.equal(
      contactsUnavailableReason('brevo', read({ BREVO_API_KEY: 'xkeysib-key' })),
      'MAIL_PROVIDER is "brevo" but BREVO_LIST_ID is not set'
    )
    assert.equal(
      contactsUnavailableReason(
        'ses',
        read({ SES_REGION: 'eu-west-1', SES_CONTACT_LIST_NAME: '' })
      ),
      'MAIL_PROVIDER is "ses" but SES_ACCESS_KEY_ID, SES_SECRET_ACCESS_KEY, ' +
        'SES_CONTACT_LIST_NAME are not set'
    )
    // SendGrid needs both the list and the unsubscribe group
    assert.equal(
      contactsUnavailableReason(
        'sendgrid',
        read({ SENDGRID_API_KEY: 'SG.key', SENDGRID_LIST_ID: 'list-uuid' })
      ),
      'MAIL_PROVIDER is "sendgrid" but SENDGRID_UNSUBSCRIBE_GROUP_ID is not set'
    )
    assert.isNull(contactsUnavailableReason('mailgun', read({ ...SETTINGS, ...LISTS })))
  })

  test('production starts without a list setting: only sending is checked', ({ assert }) => {
    for (const provider of ['resend', 'brevo', 'mailgun', 'sendgrid', 'ses'] as const) {
      assert.doesNotThrow(() => assertMailSettings('production', provider, (key) => SETTINGS[key]))
    }
  })
})
