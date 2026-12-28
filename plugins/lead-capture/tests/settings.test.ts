import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RATE_LIMIT_PER_HOUR,
  DEFAULT_RETENTION_DAYS,
  isEnabled,
  isInboundTokenTooShort,
  noticeText,
  readSettings,
} from '../src/server/settings.js'

describe('settings', () => {
  it('stores nothing until sources are configured, with 3 years of retention', () => {
    const settings = readSettings({})

    expect(settings).toEqual({
      sources: [],
      rateLimitPerHour: DEFAULT_RATE_LIMIT_PER_HOUR,
      webhookUrl: null,
      notices: {},
      retentionDays: DEFAULT_RETENTION_DAYS,
      apiOrigin: null,
      inboundToken: null,
    })
    expect(DEFAULT_RETENTION_DAYS).toBe(1095)
  })

  it('reads every setting from the environment', () => {
    const settings = readSettings({
      LEAD_CAPTURE_SOURCES: ' calculator, waitlist ,,bad source,calculator',
      LEAD_CAPTURE_RATE_LIMIT: '3',
      LEAD_CAPTURE_WEBHOOK_URL: ' https://hooks.example.com/leads ',
      LEAD_CAPTURE_NOTICES: '{"v1":"You join the newsletter","bad id":"x","v2":3}',
      LEAD_CAPTURE_RETENTION_DAYS: '30',
      APP_URL: 'https://api.example.com/some/path',
      LEAD_CAPTURE_INBOUND_TOKEN: ` ${'t'.repeat(32)} `,
    })

    expect(settings).toEqual({
      sources: ['calculator', 'waitlist'],
      rateLimitPerHour: 3,
      webhookUrl: 'https://hooks.example.com/leads',
      notices: { v1: 'You join the newsletter' },
      retentionDays: 30,
      apiOrigin: 'https://api.example.com',
      inboundToken: 't'.repeat(32),
    })
  })

  it('falls back to the defaults on invalid values', () => {
    const settings = readSettings({
      LEAD_CAPTURE_RATE_LIMIT: '-1',
      LEAD_CAPTURE_RETENTION_DAYS: 'soon',
      LEAD_CAPTURE_NOTICES: 'not json',
    })

    expect(settings.rateLimitPerHour).toBe(DEFAULT_RATE_LIMIT_PER_HOUR)
    expect(settings.retentionDays).toBe(DEFAULT_RETENTION_DAYS)
    expect(settings.notices).toEqual({})
  })

  it('collects leads only with a source and APP_URL, never the address the API listens on', () => {
    const sources = { LEAD_CAPTURE_SOURCES: 'calculator', HOST: '0.0.0.0', PORT: '3333' }

    expect(isEnabled(readSettings(sources))).toBe(false)
    expect(readSettings(sources).apiOrigin).toBeNull()
    expect(isEnabled(readSettings({ ...sources, APP_URL: 'not a url' }))).toBe(false)
    expect(isEnabled(readSettings({ ...sources, APP_URL: 'javascript:alert(1)' }))).toBe(false)
    expect(isEnabled(readSettings({ APP_URL: 'https://api.example.com' }))).toBe(false)
    expect(isEnabled(readSettings({ ...sources, APP_URL: 'https://api.example.com' }))).toBe(true)
  })

  it('turns the inbound webhook off without a token of at least 32 characters', () => {
    const short = { LEAD_CAPTURE_INBOUND_TOKEN: 't'.repeat(31) }

    expect(readSettings(short).inboundToken).toBeNull()
    expect(isInboundTokenTooShort(short)).toBe(true)
    // Unset is not a mistake: nothing to log
    expect(isInboundTokenTooShort({})).toBe(false)
    expect(isInboundTokenTooShort({ LEAD_CAPTURE_INBOUND_TOKEN: '  ' })).toBe(false)
    expect(isInboundTokenTooShort({ LEAD_CAPTURE_INBOUND_TOKEN: 't'.repeat(32) })).toBe(false)
  })

  it('reads a notice text only from the configured notices', () => {
    const settings = readSettings({ LEAD_CAPTURE_NOTICES: '{"v1":"Newsletter"}' })

    expect(noticeText(settings, 'v1')).toBe('Newsletter')
    expect(noticeText(settings, 'constructor')).toBeNull()
    expect(noticeText(settings, 'toString')).toBeNull()
  })
})
