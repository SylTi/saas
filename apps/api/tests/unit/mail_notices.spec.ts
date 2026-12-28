import { test } from '@japa/runner'
import { parseMailNotices } from '#services/providers/mail/mail_notices'
import { MAIL_PROVIDERS } from '#services/providers/mail/mail_settings'

/*
 * The payloads are the samples of each provider's documentation (linked in mail_notices.ts).
 * Long fields that play no part (headers, storage, geolocation...) are left out, and Brevo's
 * "xxxxxx" placeholders are replaced with numbers so the samples are JSON.
 */

const BREVO_MARKETING_UNSUBSCRIBE = {
  id: 123456,
  camp_id: 12,
  email: 'example@domain.com',
  campaign_name: 'My First Campaign',
  date_sent: '2020-10-09 00:00:00',
  date_event: '2020-10-09 00:00:00',
  event: 'unsubscribe',
  tag: '',
  sending_ip: '192.0.2.1',
  list_id: [3, 42],
  segment_ids: [1, 10],
  ts_sent: 1604933619,
  ts_event: 1604933737,
  ts: 1604937337,
}

const BREVO_MARKETING_SPAM = {
  id: 123456,
  camp_id: 12,
  email: 'example@domain.com',
  campaign_name: 'My First Campaign ',
  date_sent: '2020-10-09 00:00:00',
  date_event: '2020-10-09 00:00:00',
  event: 'spam',
  reason: 'undesired',
  tag: '',
  ts_sent: 1604933619,
  ts_event: 1604933737,
  ts: 1604937337,
}

const BREVO_MARKETING_HARD_BOUNCE = {
  id: 123456,
  camp_id: 12,
  email: 'example@domain.com',
  campaign_name: 'My First Campaign',
  date_sent: '2020-10-09 00:00:00',
  date_event: '2020-10-09 00:00:00',
  reason: 'deferred',
  event: 'hard_bounce',
  tag: '',
  sending_ip: '192.0.2.1',
  ts_sent: 1604933619,
  ts_event: 1604933737,
  ts: 1604937337,
}

const BREVO_TRANSACTIONAL_UNSUBSCRIBED = {
  'event': 'unsubscribed',
  'email': 'example@domain.com',
  'id': 12345,
  'date': '2020-10-09 00:00:00',
  'ts': 1604933619,
  'message-id': '201798300811.5787683@relay.domain.com',
  'ts_event': 1604933654,
  'subject': 'My first Transactional',
  'X-Mailin-custom': 'some_custom_header',
  'template_id': 22,
  'tag': '["transactionalTag"]',
  'device_used': 'MOBILE',
  'contact_id': 8,
  'ts_epoch': 1604933623,
  'sending_ip': '192.0.2.1',
  'source': 'automation',
  'step_id': 2,
  'workflow_id': 120,
}

const BREVO_TRANSACTIONAL_HARD_BOUNCE = {
  'event': 'hard_bounce',
  'email': 'example@domain.com',
  'id': 12345,
  'date': '2020-10-09 00:00:00',
  'ts': 1604933619,
  'message-id': '201798300811.5787683@relay.domain.com',
  'ts_event': 1604933654,
  'subject': 'My first Transactional',
  'X-Mailin-custom': 'some_custom_header',
  'sending_ip': '192.0.2.1',
  'template_id': 22,
  'tags': ['transac_messages'],
  'reason': 'server is down',
  'ts_epoch': 1604933653,
  'source': 'automation',
  'step_id': 2,
  'workflow_id': 120,
}

const MAILGUN_PERMANENT_FAILURE = {
  'event': 'failed',
  'id': '2kFItcrLQuKTdp-Ia2Xr7w',
  'timestamp': 1770918175.5923693,
  'log-level': 'error',
  'recipient': 'badrecipient@sample.mailgun.com',
  'recipient-domain': 'sample.mailgun.com',
  'tags': ['webhook_payload'],
  'reason': 'bounce',
  'recipient-provider': 'Other',
  'severity': 'permanent',
  'campaigns': [],
  'account': { id: '1234567890303a4bd1f33898' },
  'delivery-status': {
    'attempt-no': 1,
    'code': 550,
    'enhanced-code': '5.5.0',
    'bounce-type': 'hard',
  },
  'domain': { name: 'sample.mailgun.com' },
  'user-variables': [],
}

const MAILGUN_TEMPORARY_FAILURE = {
  'event': 'failed',
  'id': 'YusK9KhoTwe2C00iRxsEqQ',
  'timestamp': 1770919267.4288595,
  'log-level': 'warn',
  'recipient': 'tempfailrecipient@sample.mailgun.com',
  'recipient-domain': 'free.fr',
  'tags': ['webhook_payload'],
  'reason': 'generic',
  'recipient-provider': 'Free FR',
  'severity': 'temporary',
  'delivery-status': { 'attempt-no': 1, 'code': 421, 'retry-seconds': 600 },
  'domain': { name: 'sample.mailgun.com' },
  'user-variables': [],
}

const MAILGUN_UNSUBSCRIBED = {
  'event': 'unsubscribed',
  'id': '89QcW8YuSv6lhSeN3n4qnA',
  'timestamp': 1770327090.4656289,
  'log-level': 'info',
  'account': { id: '1234567890303a4bd1f33898' },
  'domain': { name: 'sample.mailgun.com' },
  'campaigns': [],
  'recipient': 'recipient@sample.mailgun.com',
  'recipient-domain': 'sample.mailgun.com',
  'recipient-provider': 'Other',
  'tags': ['*'],
  'ip': '38.142.208.162',
  'user-variables': [],
  'storage': [],
}

const MAILGUN_COMPLAINED = {
  'event': 'complained',
  'id': 'rIVDlyk8SY-mJauQoYmNFA',
  'timestamp': 1770920772.2684145,
  'log-level': 'warn',
  'account': { id: '1234567890303a4bd1f33898' },
  'domain': { name: 'sample.mailgun.com' },
  'campaigns': [],
  'recipient': 'recipient@sample.mailgun.com',
  'recipient-domain': 'sample.mailgun.com',
  'recipient-provider': 'Other',
  'tags': ['webhook_payload'],
  'user-variables': [],
  'envelope': { 'sending-ip': '161.38.194.10' },
}

const POSTMARK_BOUNCE = {
  RecordType: 'Bounce',
  MessageStream: 'outbound',
  ID: 692560173,
  Type: 'HardBounce',
  TypeCode: 1,
  Name: 'Hard bounce',
  Tag: 'Test',
  MessageID: '883953f4-6105-42a2-a16a-77a8eac79483',
  Metadata: { PropA: 'some value', PropB: 'some value' },
  ServerID: 23,
  Description:
    'The server was unable to deliver your message (ex: unknown user, mailbox not found).',
  Details: 'Test bounce details',
  Email: 'margareth@nasa.com',
  From: 'alanturing@computers.com',
  BouncedAt: '2026-11-05T16:33:54.9070259Z',
  DumpAvailable: true,
  Inactive: true,
  CanActivate: true,
  Subject: 'Saying Hello!',
  Content: '<Full dump of bounce>',
}

const POSTMARK_SPAM_COMPLAINT = {
  ...POSTMARK_BOUNCE,
  RecordType: 'SpamComplaint',
  ID: 692560174,
  Type: 'SpamComplaint',
  TypeCode: 100001,
  Name: 'Spam complaint',
  Tag: 'welcome-email',
  Description: 'The subscriber explicitly marked this message as spam.',
  Details: 'Test spam complaint details',
  CanActivate: false,
  Content: '<Abuse report dump>',
}

const POSTMARK_SUBSCRIPTION_CHANGE = {
  RecordType: 'SubscriptionChange',
  MessageID: '883953f4-6105-42a2-a16a-77a8eac79483',
  ServerID: 23,
  MessageStream: 'outbound',
  ChangedAt: '2026-11-05T16:33:54.9070259Z',
  Recipient: 'margareth@nasa.com',
  Origin: 'Recipient',
  SuppressSending: true,
  SuppressionReason: 'HardBounce',
  Tag: 'welcome-email',
  Metadata: { PropA: 'some value', PropB: 'some value' },
}

const RESEND_BOUNCED = {
  type: 'email.bounced',
  created_at: '2026-11-22T23:41:12.126Z',
  data: {
    broadcast_id: '8b146471-e88e-4322-86af-016cd36fd216',
    created_at: '2026-11-22T23:41:11.894Z',
    email_id: '56761188-7520-42d8-8898-ff6fc54ce618',
    message_id: '<111-222-333@email.example.com>',
    from: 'Acme <onboarding@resend.dev>',
    to: ['delivered@resend.dev'],
    subject: 'Sending this example',
    template_id: '43f68331-0622-4e15-8202-246a0388854b',
    bounce: {
      message:
        "The recipient's email address is on the suppression list because it has a recent history of producing hard bounces.",
      subType: 'Suppressed',
      type: 'Permanent',
    },
    tags: { category: 'confirm_email' },
  },
}

const RESEND_COMPLAINED = {
  type: 'email.complained',
  created_at: '2026-02-22T23:41:12.126Z',
  data: {
    broadcast_id: '8b146471-e88e-4322-86af-016cd36fd216',
    created_at: '2026-02-22T23:41:11.894Z',
    email_id: '56761188-7520-42d8-8898-ff6fc54ce618',
    message_id: '<111-222-333@email.example.com>',
    from: 'Acme <onboarding@resend.dev>',
    to: ['delivered@resend.dev'],
    subject: 'Sending this example',
    template_id: '43f68331-0622-4e15-8202-246a0388854b',
    tags: { category: 'confirm_email' },
  },
}

const RESEND_CONTACT_UPDATED = {
  type: 'contact.updated',
  created_at: '2026-10-11T23:47:56.678Z',
  data: {
    id: 'e169aa45-1ecf-4183-9955-b1499d5701d3',
    audience_id: '78261eea-8f8b-4381-83c6-79fa7120f1cf',
    segment_ids: ['78261eea-8f8b-4381-83c6-79fa7120f1cf'],
    created_at: '2026-10-10T15:11:54.110Z',
    updated_at: '2026-10-11T23:47:56.678Z',
    email: 'steve.wozniak@gmail.com',
    first_name: 'Steve',
    last_name: 'Wozniak',
    unsubscribed: false,
  },
}

const SENDGRID_EVENTS = [
  {
    'email': 'alex@example.com',
    'timestamp': 1513299569,
    'smtp-id': '<14c5d75ce93.dfd.64b469@ismtpd-555>',
    'bounce_classification': 'Invalid Address',
    'event': 'bounce',
    'category': 'cat facts',
    'sg_event_id': '6g4ZI7SA-xmRDv57GoPIPw==',
    'sg_message_id': '14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0',
    'reason': '500 unknown recipient',
    'status': '5.0.0',
    'type': 'bounce',
  },
  {
    'email': 'blocked@example.com',
    'timestamp': 1513299569,
    'smtp-id': '<14c5d75ce93.dfd.64b469@ismtpd-555>',
    'bounce_classification': 'Invalid Address',
    'event': 'bounce',
    'category': 'cat facts',
    'sg_event_id': '6g4ZI7SA-xmRDv57GoPIPw==',
    'sg_message_id': '14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0',
    'reason': '500 unknown recipient',
    'status': '5.0.0',
    'type': 'blocked',
  },
  {
    'email': 'spam@example.com',
    'timestamp': 1513299569,
    'smtp-id': '<14c5d75ce93.dfd.64b469@ismtpd-555>',
    'event': 'spamreport',
    'sg_event_id': '37nvH5QBz858KGVYCM4uOA==',
    'sg_message_id': '14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0',
  },
  {
    email: 'unsubscribe@example.com',
    timestamp: 1513299569,
    event: 'unsubscribe',
    category: 'cat facts',
    sg_event_id: 'zz_BjPgU_5pS-J8vlfB1sg==',
    sg_message_id: '14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0',
  },
  {
    'email': 'group@example.com',
    'timestamp': 1513299569,
    'smtp-id': '<14c5d75ce93.dfd.64b469@ismtpd-555>',
    'event': 'group_unsubscribe',
    'category': 'cat facts',
    'sg_event_id': 'ahSCB7xYcXFb-hEaawsPRw==',
    'sg_message_id': '14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0',
    'useragent': 'Mozilla/4.0 (compatible; MSIE 6.1; Windows XP)',
    'ip': '255.255.255.255',
    'url': 'http://www.example.com/',
    'asm_group_id': 10,
  },
  {
    'email': 'resubscribed@example.com',
    'timestamp': 1513299569,
    'smtp-id': '<14c5d75ce93.dfd.64b469@ismtpd-555>',
    'event': 'group_resubscribe',
    'asm_group_id': 10,
  },
]

const SES_MAIL = {
  timestamp: '2016-01-27T14:59:38.237Z',
  messageId: '00000137860315fd-34208509-5b74-41f3-95c5-22c1edc3c924-000000',
  source: 'john@example.com',
  sourceArn: 'arn:aws:ses:us-east-1:888888888888:identity/example.com',
  sourceIp: '127.0.3.0',
  sendingAccountId: '123456789012',
  callerIdentity: 'IAM_user_or_role_name',
  destination: ['jane@example.com', 'mary@example.com', 'richard@example.com'],
  headersTruncated: false,
}

const SES_BOUNCE = {
  notificationType: 'Bounce',
  bounce: {
    bounceType: 'Permanent',
    bounceSubType: 'General',
    bouncedRecipients: [
      { emailAddress: 'jane@example.com' },
      { emailAddress: 'richard@example.com' },
    ],
    timestamp: '2016-01-27T14:59:38.237Z',
    feedbackId: '00000137860315fd-869464a4-8680-4114-98d3-716fe35851f9-000000',
    remoteMtaIp: '127.0.2.0',
  },
  mail: SES_MAIL,
}

const SES_COMPLAINT = {
  notificationType: 'Complaint',
  complaint: {
    userAgent: 'AnyCompany Feedback Loop (V0.01)',
    complainedRecipients: [{ emailAddress: 'richard@example.com' }],
    complaintFeedbackType: 'abuse',
    arrivalDate: '2016-01-27T14:59:38.237Z',
    timestamp: '2016-01-27T14:59:38.237Z',
    feedbackId: '000001378603177f-18c07c78-fa81-4a58-9dd1-fedc3cb8f49a-000000',
  },
  mail: SES_MAIL,
}

const SES_SUBSCRIPTION = {
  eventType: 'Subscription',
  mail: {
    timestamp: '2022-01-12T01:00:14.340Z',
    source: 'sender@example.com',
    sourceArn: 'arn:aws:ses:us-east-1:123456789012:identity/sender@example.com',
    sendingAccountId: '123456789012',
    messageId: 'EXAMPLEe4bccb684-777bc8de-afa7-4970-92b0-f515137b1497-000000',
    destination: ['recipient@example.com'],
    headersTruncated: false,
  },
  subscription: {
    contactList: 'ContactListName',
    timestamp: '2022-01-12T01:00:17.910Z',
    source: 'UnsubscribeHeader',
    newTopicPreferences: {
      unsubscribeAll: true,
      topicSubscriptionStatus: [{ topicName: 'ExampleTopicName', subscriptionStatus: 'OptOut' }],
    },
    oldTopicPreferences: {
      unsubscribeAll: false,
      topicSubscriptionStatus: [{ topicName: 'ExampleTopicName', subscriptionStatus: 'OptOut' }],
    },
  },
}

/** The SNS HTTP notification that carries an SES message */
function snsNotification(message: unknown) {
  return {
    Type: 'Notification',
    MessageId: '22b80b92-fdea-4c2c-8f9d-bdfb0c7bf324',
    TopicArn: 'arn:aws:sns:us-west-2:123456789012:MyTopic',
    Message: JSON.stringify(message),
    Timestamp: '2012-05-02T00:54:06.655Z',
    SignatureVersion: '1',
    Signature: 'EXAMPLEw6JRN...',
    SigningCertURL:
      'https://sns.us-west-2.amazonaws.com/SimpleNotificationService-f3ecfb7224c7233fe7bb5f59f96de52f.pem',
  }
}

test.group('Mail notices', () => {
  test('brevo: marketing and transactional unsubscribes, spam and hard bounces', ({ assert }) => {
    const email = 'example@domain.com'
    assert.deepEqual(parseMailNotices('brevo', BREVO_MARKETING_UNSUBSCRIBE), [
      { email, reason: 'unsubscribed' },
    ])
    assert.deepEqual(parseMailNotices('brevo', BREVO_MARKETING_SPAM), [
      { email, reason: 'complained' },
    ])
    assert.deepEqual(parseMailNotices('brevo', BREVO_MARKETING_HARD_BOUNCE), [
      { email, reason: 'bounced' },
    ])
    assert.deepEqual(parseMailNotices('brevo', BREVO_TRANSACTIONAL_UNSUBSCRIBED), [
      { email, reason: 'unsubscribed' },
    ])
    assert.deepEqual(parseMailNotices('brevo', BREVO_TRANSACTIONAL_HARD_BOUNCE), [
      { email, reason: 'bounced' },
    ])
    assert.deepEqual(
      parseMailNotices('brevo', { ...BREVO_TRANSACTIONAL_HARD_BOUNCE, event: 'soft_bounce' }),
      []
    )
  })

  test('mailgun: unsubscribes, complaints and permanent failures only', ({ assert }) => {
    assert.deepEqual(parseMailNotices('mailgun', MAILGUN_PERMANENT_FAILURE), [
      { email: 'badrecipient@sample.mailgun.com', reason: 'bounced' },
    ])
    assert.deepEqual(parseMailNotices('mailgun', MAILGUN_TEMPORARY_FAILURE), [])
    assert.deepEqual(parseMailNotices('mailgun', MAILGUN_UNSUBSCRIBED), [
      { email: 'recipient@sample.mailgun.com', reason: 'unsubscribed' },
    ])
    assert.deepEqual(parseMailNotices('mailgun', MAILGUN_COMPLAINED), [
      { email: 'recipient@sample.mailgun.com', reason: 'complained' },
    ])
  })

  test('mailgun: the event may come under "event-data" with the signature', ({ assert }) => {
    const signed = {
      'signature': { timestamp: '1529006854', token: 'a8ce0edb', signature: 'd2271d12' },
      'event-data': MAILGUN_UNSUBSCRIBED,
    }

    assert.deepEqual(parseMailNotices('mailgun', signed), [
      { email: 'recipient@sample.mailgun.com', reason: 'unsubscribed' },
    ])
  })

  test('postmark: hard bounces, spam complaints and suppressions', ({ assert }) => {
    const email = 'margareth@nasa.com'
    assert.deepEqual(parseMailNotices('postmark', POSTMARK_BOUNCE), [{ email, reason: 'bounced' }])
    assert.deepEqual(parseMailNotices('postmark', { ...POSTMARK_BOUNCE, Type: 'SoftBounce' }), [])
    assert.deepEqual(parseMailNotices('postmark', POSTMARK_SPAM_COMPLAINT), [
      { email, reason: 'complained' },
    ])
    assert.deepEqual(parseMailNotices('postmark', POSTMARK_SUBSCRIPTION_CHANGE), [
      { email, reason: 'bounced' },
    ])
    assert.deepEqual(
      parseMailNotices('postmark', {
        ...POSTMARK_SUBSCRIPTION_CHANGE,
        SuppressionReason: 'ManualSuppression',
      }),
      [{ email, reason: 'unsubscribed' }]
    )
    // A reactivation
    assert.deepEqual(
      parseMailNotices('postmark', {
        ...POSTMARK_SUBSCRIPTION_CHANGE,
        SuppressSending: false,
        SuppressionReason: null,
      }),
      []
    )
  })

  test('resend: permanent bounces, complaints and unsubscribed contacts', ({ assert }) => {
    assert.deepEqual(parseMailNotices('resend', RESEND_BOUNCED), [
      { email: 'delivered@resend.dev', reason: 'bounced' },
    ])
    assert.deepEqual(
      parseMailNotices('resend', {
        ...RESEND_BOUNCED,
        data: { ...RESEND_BOUNCED.data, bounce: { type: 'Temporary', subType: 'General' } },
      }),
      []
    )
    assert.deepEqual(parseMailNotices('resend', RESEND_COMPLAINED), [
      { email: 'delivered@resend.dev', reason: 'complained' },
    ])
    // The sample is an update that leaves the contact subscribed
    assert.deepEqual(parseMailNotices('resend', RESEND_CONTACT_UPDATED), [])
    assert.deepEqual(
      parseMailNotices('resend', {
        ...RESEND_CONTACT_UPDATED,
        data: { ...RESEND_CONTACT_UPDATED.data, unsubscribed: true },
      }),
      [{ email: 'steve.wozniak@gmail.com', reason: 'unsubscribed' }]
    )
  })

  test('sendgrid: a batch of events, soft bounces and other events left out', ({ assert }) => {
    assert.deepEqual(parseMailNotices('sendgrid', SENDGRID_EVENTS), [
      { email: 'alex@example.com', reason: 'bounced' },
      { email: 'spam@example.com', reason: 'complained' },
      { email: 'unsubscribe@example.com', reason: 'unsubscribed' },
      { email: 'group@example.com', reason: 'unsubscribed' },
    ])
  })

  test('sendgrid: only the unsubscribes of the configured group count', ({ assert }) => {
    const unsubscribes = (groupId: number) =>
      parseMailNotices('sendgrid', SENDGRID_EVENTS, groupId).filter(
        ({ reason }) => reason === 'unsubscribed'
      )

    // The sample's group_unsubscribe is for group 10
    assert.deepEqual(unsubscribes(10), [
      { email: 'unsubscribe@example.com', reason: 'unsubscribed' },
      { email: 'group@example.com', reason: 'unsubscribed' },
    ])
    assert.deepEqual(unsubscribes(11), [
      { email: 'unsubscribe@example.com', reason: 'unsubscribed' },
    ])
  })

  test('ses: bounces, complaints and unsubscribes, bare or inside SNS', ({ assert }) => {
    const bounced = [
      { email: 'jane@example.com', reason: 'bounced' },
      { email: 'richard@example.com', reason: 'bounced' },
    ]
    assert.deepEqual(parseMailNotices('ses', SES_BOUNCE), bounced)
    assert.deepEqual(parseMailNotices('ses', snsNotification(SES_BOUNCE)), bounced)
    // SNS posts text/plain: the caller may hand over the raw body
    assert.deepEqual(parseMailNotices('ses', JSON.stringify(snsNotification(SES_BOUNCE))), bounced)
    assert.deepEqual(
      parseMailNotices('ses', {
        ...SES_BOUNCE,
        bounce: { ...SES_BOUNCE.bounce, bounceType: 'Transient' },
      }),
      []
    )
    assert.deepEqual(parseMailNotices('ses', snsNotification(SES_COMPLAINT)), [
      { email: 'richard@example.com', reason: 'complained' },
    ])
    // Event publishing uses eventType instead of notificationType
    const published = { ...SES_COMPLAINT, notificationType: undefined, eventType: 'Complaint' }
    assert.deepEqual(parseMailNotices('ses', published), [
      { email: 'richard@example.com', reason: 'complained' },
    ])
    assert.deepEqual(parseMailNotices('ses', snsNotification(SES_SUBSCRIPTION)), [
      { email: 'recipient@example.com', reason: 'unsubscribed' },
    ])
  })

  test('ses: the SNS subscription confirmation carries no notice', ({ assert }) => {
    assert.deepEqual(
      parseMailNotices('ses', {
        Type: 'SubscriptionConfirmation',
        Message: 'You have chosen to subscribe to the topic',
        SubscribeURL: 'https://sns.us-west-2.amazonaws.com/?Action=ConfirmSubscription',
      }),
      []
    )
  })

  test('malformed or unrelated payloads give an empty list, never a throw', ({ assert }) => {
    const payloads: unknown[] = [
      undefined,
      null,
      '',
      'not json',
      '{"Type":"Notification","Message":"{broken"}',
      42,
      [],
      [null, 'x', 7],
      {},
      { event: 'opened', email: 'a@example.com' },
      { event: 'unsubscribe', email: 42 },
      { event: 'unsubscribe', email: 'no-at-sign' },
      { 'event-data': null, 'event': 'complained' },
      { type: 'email.complained', data: { to: null } },
      { type: 'email.bounced', data: 'x' },
      { notificationType: 'Bounce', bounce: { bounceType: 'Permanent', bouncedRecipients: 'x' } },
      { eventType: 'Subscription', subscription: null, mail: { destination: ['a@example.com'] } },
      { RecordType: 'SubscriptionChange', SuppressSending: true, SuppressionReason: {} },
    ]

    for (const provider of MAIL_PROVIDERS) {
      for (const payload of payloads) {
        assert.deepEqual(parseMailNotices(provider, payload), [], `${provider}: ${String(payload)}`)
      }
    }
  })

  test('smtp and log send no webhooks', ({ assert }) => {
    assert.deepEqual(parseMailNotices('smtp', BREVO_MARKETING_SPAM), [])
    assert.deepEqual(parseMailNotices('log', SENDGRID_EVENTS), [])
  })
})
