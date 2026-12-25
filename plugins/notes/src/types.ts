/**
 * Notes Plugin Types
 *
 * Type definitions for the notes plugin.
 */

/**
 * Note entity.
 */
export interface Note {
  id: number
  tenantId: number
  userId: number
  title: string
  content: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Create note request.
 */
export interface CreateNoteDTO {
  title: string
  content?: string
}

/**
 * Update note request.
 */
export interface UpdateNoteDTO {
  title?: string
  content?: string
}

/**
 * Note response.
 */
export interface NoteDTO {
  id: number
  title: string
  content: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Note in a list response. `content` is only an excerpt of the first
 * NOTE_EXCERPT_LENGTH characters: fetch the note to read or edit it in full.
 */
export type NoteListItemDTO = NoteDTO

export const NOTE_TITLE_MAX_LENGTH = 255
export const NOTE_CONTENT_MAX_LENGTH = 50_000
export const NOTE_EXCERPT_LENGTH = 300

/**
 * Notes plugin abilities.
 */
export const NOTES_ABILITIES = {
  NOTE_READ: 'notes.note.read',
  NOTE_WRITE: 'notes.note.write',
  NOTE_DELETE: 'notes.note.delete',
} as const

export type NotesAbility = (typeof NOTES_ABILITIES)[keyof typeof NOTES_ABILITIES]
