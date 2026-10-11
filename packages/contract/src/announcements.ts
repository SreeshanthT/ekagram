import { z } from 'zod'
import { ANNOUNCEMENT_PLANS, ANNOUNCEMENT_PLATFORMS } from './constants'

/** Announcements (#160): news and maintenance notices the team sends to the apps. */

export const announcementKindSchema = z.enum(['banner', 'modal'])
export const announcementPlatformSchema = z.enum(ANNOUNCEMENT_PLATFORMS)
export const announcementPlanSchema = z.enum(ANNOUNCEMENT_PLANS)

/** What an app gets: only what it shows. */
export const announcementSchema = z.object({
  id: z.string(),
  /** Changes when it's edited: a dismissal is of one version, so a correction shows again. */
  version: z.string(),
  title: z.string(),
  body: z.string(),
  kind: announcementKindSchema
})
export type Announcement = z.infer<typeof announcementSchema>

/** What an admin writes. Empty platforms or plans means everyone; no end means until unpublished. */
export const announcementInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(2000),
    kind: announcementKindSchema,
    platforms: z.array(announcementPlatformSchema).max(ANNOUNCEMENT_PLATFORMS.length),
    plans: z.array(announcementPlanSchema).max(ANNOUNCEMENT_PLANS.length),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }).nullable(),
    published: z.boolean()
  })
  .refine((a) => a.endsAt === null || Date.parse(a.endsAt) > Date.parse(a.startsAt), {
    message: 'It must end after it starts',
    path: ['endsAt']
  })
export type AnnouncementInput = z.infer<typeof announcementInputSchema>

/** An announcement as the dashboard lists it. */
export const adminAnnouncementSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  kind: announcementKindSchema,
  platforms: z.array(announcementPlatformSchema),
  plans: z.array(announcementPlanSchema),
  startsAt: z.string(),
  endsAt: z.string().nullable(),
  published: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string()
})
