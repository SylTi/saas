import { afterEach, describe, expect, it } from 'vitest'
import { adminNavFilter } from '../src/server.js'

describe('adminNavFilter', () => {
  afterEach(() => {
    delete process.env.LEAD_CAPTURE_SOURCES
    delete process.env.APP_URL
  })

  it('leaves the admin navigation alone until leads are collected', () => {
    expect(adminNavFilter([])).toEqual([])
    process.env.LEAD_CAPTURE_SOURCES = 'calculator'
    // No APP_URL: no unsubscribe links, so no leads
    expect(adminNavFilter([])).toEqual([])
  })

  it('links the leads page for admins once a source and APP_URL are configured', () => {
    process.env.LEAD_CAPTURE_SOURCES = 'calculator'
    process.env.APP_URL = 'https://api.example.com'

    const [section] = adminNavFilter([])

    expect(section.id).toBe('lead-capture.admin')
    expect(section.items).toMatchObject([
      { id: 'lead-capture.leads', href: '/apps/lead-capture', requires: { capability: 'admin' } },
    ])
  })
})
