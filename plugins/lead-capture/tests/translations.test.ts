import { describe, expect, it } from 'vitest'
import { translations } from '../src/translations.js'

describe('lead-capture translations', () => {
  it('has a French value for every English key and no French-only key', () => {
    const { en, fr } = translations

    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort())
    const empty = Object.keys(en).filter((key) => !fr[key]?.trim())
    expect(empty).toEqual([])
  })
})
