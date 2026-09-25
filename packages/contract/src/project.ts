import { z } from 'zod'
import { hexColorSchema, idSchema, tagSchema, updatedAtSchema } from './common'

export const projectSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(200),
  color: hexColorSchema,
  createdAt: z.string(),
  updatedAt: updatedAtSchema
})
export type Project = z.infer<typeof projectSchema>

export const newProjectSchema = projectSchema.pick({ name: true, color: true })
export type NewProject = z.infer<typeof newProjectSchema>

/** A saved combination of tags (AND-matched: a task must carry every tag) for quick recall. */
export const savedFilterSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(100),
  tags: z.array(tagSchema).min(1).max(20),
  updatedAt: updatedAtSchema
})
export type SavedFilter = z.infer<typeof savedFilterSchema>

export const newSavedFilterSchema = savedFilterSchema.pick({ name: true, tags: true })
export type NewSavedFilter = z.infer<typeof newSavedFilterSchema>
