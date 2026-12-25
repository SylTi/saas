import { setTimeout } from 'node:timers/promises'
import { adminDb } from './plugin_purchase_fixtures.js'

/** Wait until this many queries of the test database wait for a lock */
export async function waitForBlockedQueries(count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await adminDb().rawQuery(
      "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    if (rows.length >= count) return
    await setTimeout(25)
  }
  throw new Error(`Fewer than ${count} queries are waiting for a lock`)
}
