/**
 * Notes Plugin - MCP tools
 *
 * Demo of the `mcp:tools` filter of the MCP plugin (SaasBackbone/plugin-mcp): each tool calls
 * one route of the "assistant" token kind in plugin.meta.json, with the assistant's token.
 */

import type { McpToolDefinition, McpToolsFilterValue } from '@saas/plugins-core'
import { NOTE_CONTENT_MAX_LENGTH, NOTE_TITLE_MAX_LENGTH } from './types.js'

const NOTES = '/api/v1/apps/notes/notes'

const noteId = { type: 'integer', minimum: 1, description: 'Note ID' } as const
const title = { type: 'string', maxLength: NOTE_TITLE_MAX_LENGTH } as const
const content = { type: 'string', maxLength: NOTE_CONTENT_MAX_LENGTH } as const

export const notesMcpTools: McpToolDefinition[] = [
  {
    name: 'list_notes',
    title: 'List notes',
    description:
      'List the notes of the workspace, newest first. Each note has only the first 300 characters of its content: use get_note to read one in full.',
    route: `GET ${NOTES}`,
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    request: ({ page, limit }) => ({
      query: {
        ...(typeof page === 'number' ? { page } : {}),
        ...(typeof limit === 'number' ? { limit } : {}),
      },
    }),
  },
  {
    name: 'get_note',
    title: 'Read a note',
    description: 'Read one note in full.',
    route: `GET ${NOTES}/:id`,
    inputSchema: {
      type: 'object',
      properties: { id: noteId },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    request: ({ id }) => ({ params: { id: String(id ?? '') } }),
  },
  {
    name: 'create_note',
    title: 'Create a note',
    description: 'Create a note in the workspace.',
    route: `POST ${NOTES}`,
    inputSchema: {
      type: 'object',
      properties: { title, content },
      required: ['title'],
      additionalProperties: false,
    },
    request: ({ title: noteTitle, content: noteContent }) => ({
      body: { title: noteTitle, content: noteContent },
    }),
  },
  {
    name: 'update_note',
    title: 'Edit a note',
    description: 'Change the title or the content of a note. Read it first with get_note.',
    route: `PUT ${NOTES}/:id`,
    inputSchema: {
      type: 'object',
      properties: { id: noteId, title, content },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { idempotentHint: true },
    request: ({ id, title: noteTitle, content: noteContent }) => ({
      params: { id: String(id ?? '') },
      body: { title: noteTitle, content: noteContent },
    }),
  },
  {
    name: 'delete_note',
    title: 'Delete a note',
    description: 'Delete a note for good. Ask the user to confirm first.',
    route: `DELETE ${NOTES}/:id`,
    inputSchema: {
      type: 'object',
      properties: { id: noteId },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true, idempotentHint: true },
    request: ({ id }) => ({ params: { id: String(id ?? '') } }),
  },
]

/**
 * Listener of `mcp:tools`: append the notes tools and their instructions.
 */
export function addNotesMcpTools(value: McpToolsFilterValue): McpToolsFilterValue {
  return {
    instructions: [
      ...value.instructions,
      'The notes tools read and write the notes of the workspace the user connected.',
    ],
    tools: [...value.tools, ...notesMcpTools],
  }
}
