import { afterEach, describe, expect, it } from 'vitest'
import { adminNavFilter } from '../src/server.js'

describe('adminNavFilter', () => {
  afterEach(() => {
    delete process.env.LEAD_CAPTURE_SOURCES
  })

  it('leaves the admin navigation alone until a source is configured', () => {
    expect(adminNavFilter([])).toEqual([])
  })

  it('links the leads page for admins once a source is configured', () => {
    process.env.LEAD_CAPTURE_SOURCES = 'calculator'

    const [section] = adminNavFilter([])

    expect(section.id).toBe('lead-capture.admin')
    expect(section.items).toMatchObject([
      { id: 'lead-capture.leads', href: '/apps/lead-capture', requires: { capability: 'admin' } },
    ])
  })
})
