import { z } from 'zod'

export const backupResultSchema = z.object({
  success: z.boolean(),
  path: z.string().optional(),
  error: z.string().optional()
})
export type BackupResult = z.infer<typeof backupResultSchema>

export const exportFormatSchema = z.enum(['csv', 'json'])
export type ExportFormat = z.infer<typeof exportFormatSchema>

/** JSON export writes one file; CSV export writes one file per table - hence `paths`, not `path`. */
export const exportResultSchema = z.object({
  success: z.boolean(),
  paths: z.array(z.string()).optional(),
  error: z.string().optional()
})
export type ExportResult = z.infer<typeof exportResultSchema>
