import { describe, expect, it } from 'vitest'
import { SKELETON_TRANSLATIONS } from '@/lib/i18n/skeleton-translations'

describe('SKELETON_TRANSLATIONS', () => {
  it('has a French value for every English key and no French-only key', () => {
    const { en, fr } = SKELETON_TRANSLATIONS

    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort())
    const empty = Object.keys(en).filter((key) => !fr[key]?.trim())
    expect(empty).toEqual([])
  })
})
