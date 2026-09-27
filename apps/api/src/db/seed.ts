import type { Task } from '@ekagram/contract'
import { hashPassword } from 'better-auth/crypto'
import type { Db } from './client'
import { focusSessionToRow, projectToRow, savedFilterToRow, taskToRow } from './mappers'
import { accounts, focusSessions, projects, savedFilters, tasks, users, userSettings } from './schema'

/** The demo account: sign in with DEMO_EMAIL / DEMO_PASSWORD (local development only). */
export const DEMO_USER_ID = 'demo-user'
export const DEMO_EMAIL = 'demo@ekagram.local'
export const DEMO_PASSWORD = 'ekagram-demo-1234'

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)

/**
 * Inserts a small, realistic data set for local development: a verified demo account with a password,
 * projects, tasks across the date buckets,
 * a week of focus sessions, a saved filter and a changed setting. Idempotent - rows that already exist
 * (same user and id) are left untouched, so it is safe to run repeatedly.
 */
export async function seedDemoData(db: Db, userId: string = DEMO_USER_ID): Promise<void> {
  const now = new Date().toISOString()
  const task = (id: string, overrides: Partial<Task>): Task => ({
    id,
    title: 'Task',
    dueDate: isoDay(0),
    completed: false,
    createdAt: now,
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt: now,
    ...overrides
  })

  const passwordHash = await hashPassword(DEMO_PASSWORD)
  await db.transaction(async (tx) => {
    await tx
      .insert(users)
      .values({
        id: userId,
        name: 'Demo User',
        email: userId === DEMO_USER_ID ? DEMO_EMAIL : `${userId}@ekagram.local`,
        emailVerified: true
      })
      .onConflictDoNothing()
    await tx
      .insert(accounts)
      .values({
        id: `${userId}-credential`,
        userId,
        accountId: userId,
        providerId: 'credential',
        password: passwordHash,
        updatedAt: new Date(now)
      })
      .onConflictDoNothing()

    await tx
      .insert(projects)
      .values([
        projectToRow(userId, {
          id: 'demo-project-work',
          name: 'Work',
          color: '#1e90ff',
          createdAt: now,
          updatedAt: now
        }),
        projectToRow(userId, {
          id: 'demo-project-study',
          name: 'Study',
          color: '#32cd32',
          createdAt: now,
          updatedAt: now
        })
      ])
      .onConflictDoNothing()

    await tx
      .insert(tasks)
      .values(
        [
          task('demo-task-report', {
            title: 'Write quarterly report',
            projectId: 'demo-project-work',
            estimatedPomodoros: 4,
            completedPomodoros: 2,
            priority: true,
            tags: ['writing'],
            subtasks: [
              { id: 'demo-sub-outline', title: 'Outline', completed: true },
              { id: 'demo-sub-draft', title: 'First draft', completed: false }
            ]
          }),
          task('demo-task-review', {
            title: 'Review pull requests',
            projectId: 'demo-project-work',
            dueDate: isoDay(1)
          }),
          task('demo-task-chapter', { title: 'Read chapter 5', projectId: 'demo-project-study', dueDate: isoDay(3) }),
          task('demo-task-standup', {
            title: 'Daily standup notes',
            recurrence: { type: 'daily' },
            tags: ['routine']
          }),
          task('demo-task-done', {
            title: 'Plan the week',
            completed: true,
            completedAt: now,
            dueDate: isoDay(-1),
            completedPomodoros: 1
          })
        ].map((t) => taskToRow(userId, t))
      )
      .onConflictDoNothing()

    const sessions = Array.from({ length: 7 }, (_, i) => {
      const startedAt = new Date(Date.now() - i * 86_400_000 - 2 * 3_600_000).toISOString()
      return focusSessionToRow(userId, {
        id: `demo-session-${i}`,
        taskId: 'demo-task-report',
        startedAt,
        durationSeconds: 1500,
        updatedAt: startedAt
      })
    })
    await tx.insert(focusSessions).values(sessions).onConflictDoNothing()

    await tx
      .insert(savedFilters)
      .values(
        savedFilterToRow(userId, { id: 'demo-filter-writing', name: 'Writing', tags: ['writing'], updatedAt: now })
      )
      .onConflictDoNothing()

    await tx
      .insert(userSettings)
      .values({ userId, key: 'workDurationMin', value: 50, updatedAt: new Date(now) })
      .onConflictDoNothing()
  })
}
