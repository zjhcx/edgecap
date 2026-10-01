// Only expose known configuration problems, never database URLs or driver details.
export function storageErrorResponse(error) {
  if (error.message === 'DATABASE_URL is required') {
    return { success: false, error: 'DATABASE_URL is not configured', code: 'DATABASE_NOT_CONFIGURED' };
  }
  if ((error.code === '42883' && /cap_command/.test(error.message)) ||
      (error.code === '42P01' && /cap_storage/.test(error.message))) {
    return { success: false, error: 'Database schema is not initialized. Run bun run db:migrate against this deployment database.', code: 'DATABASE_NOT_INITIALIZED' };
  }
  return { success: false, error: 'Storage unavailable', code: 'STORAGE_UNAVAILABLE' };
}
