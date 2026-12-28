import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RATE_LIMIT_PER_HOUR,
  DEFAULT_RETENTION_DAYS,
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
      apiOrigin: 'http://localhost:3333',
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
    })

    expect(settings).toEqual({
      sources: ['calculator', 'waitlist'],
      rateLimitPerHour: 3,
      webhookUrl: 'https://hooks.example.com/leads',
      notices: { v1: 'You join the newsletter' },
      retentionDays: 30,
      apiOrigin: 'https://api.example.com',
    })
  })

  it('falls back to the defaults on invalid values', () => {
    const settings = readSettings({
      LEAD_CAPTURE_RATE_LIMIT: '-1',
      LEAD_CAPTURE_RETENTION_DAYS: 'soon',
      LEAD_CAPTURE_NOTICES: 'not json',
      HOST: '127.0.0.1',
      PORT: '4000',
    })

    expect(settings.rateLimitPerHour).toBe(DEFAULT_RATE_LIMIT_PER_HOUR)
    expect(settings.retentionDays).toBe(DEFAULT_RETENTION_DAYS)
    expect(settings.notices).toEqual({})
    expect(settings.apiOrigin).toBe('http://127.0.0.1:4000')
  })
})
