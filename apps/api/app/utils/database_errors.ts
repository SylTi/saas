/** Whether PostgreSQL raised the error with this SQLSTATE */
function hasSqlState(error: unknown, sqlState: string): boolean {
  return error instanceof Error && 'code' in error && error.code === sqlState
}

export function isUniqueViolation(error: unknown): boolean {
  return hasSqlState(error, '23505')
}

export function isForeignKeyViolation(error: unknown): boolean {
  return hasSqlState(error, '23503')
}
