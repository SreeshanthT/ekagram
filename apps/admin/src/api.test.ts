import { describe, expect, it, vi } from 'vitest'
import { ApiError, createAdminApi } from './api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stepUpRequired = () => json(403, { error: { code: 'step_up_required', message: 'Confirm your password' } })

describe('the admin API client', () => {
  it('sends the session cookie and JSON, and reads the answer', async () => {
    const fetchImpl = vi.fn(async () => json(200, { ok: 1 }))
    const api = createAdminApi('http://api.test', fetchImpl as typeof fetch)
    expect(await api.send('PATCH', '/admin/plans/free/limits', { a: 1 })).toEqual({ ok: 1 })
    expect(fetchImpl).toHaveBeenCalledWith('http://api.test/admin/plans/free/limits', {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: '{"a":1}'
    })
  })

  it('asks for the password when an action needs a step-up, then tries once more', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(stepUpRequired())
      .mockResolvedValueOnce(json(200, { done: true }))
    const api = createAdminApi('http://api.test', fetchImpl as typeof fetch)
    const prompt = vi.fn(async () => true)
    api.onStepUp(prompt)
    expect(await api.send('POST', '/admin/x')).toEqual({ done: true })
    expect(prompt).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('asks once for every request refused while the prompt is open', async () => {
    const answers = [stepUpRequired(), stepUpRequired(), json(200, { a: 1 }), json(200, { b: 2 })]
    const fetchImpl = vi.fn(async () => answers.shift()!)
    const api = createAdminApi('http://api.test', fetchImpl as typeof fetch)
    let confirm!: (ok: boolean) => void
    const prompt = vi.fn(() => new Promise<boolean>((resolve) => (confirm = resolve)))
    api.onStepUp(prompt)
    const both = Promise.all([api.send('POST', '/admin/a'), api.send('POST', '/admin/b')])
    await vi.waitFor(() => expect(prompt).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 0)) // the second refusal reaches the same prompt
    confirm(true)
    expect(await both).toEqual([{ a: 1 }, { b: 2 }])
    expect(prompt).toHaveBeenCalledOnce()
  })

  it('reads an answer that isn’t the API’s (a proxy’s error page) as unavailable', async () => {
    const api = createAdminApi(
      'http://api.test',
      (async () => new Response('<html>Bad gateway</html>', { status: 502 })) as typeof fetch
    )
    await expect(api.get('/admin/me')).rejects.toMatchObject({ status: 502, code: 'unavailable' })
  })

  it('gives up with the refusal if the admin cancels the prompt', async () => {
    const fetchImpl = vi.fn(async () => stepUpRequired())
    const api = createAdminApi('http://api.test', fetchImpl as typeof fetch)
    api.onStepUp(async () => false)
    await expect(api.send('POST', '/admin/x')).rejects.toMatchObject({ status: 403, code: 'step_up_required' })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('reports no answer as offline, and other refusals with their code', async () => {
    const offline = createAdminApi('http://api.test', (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch)
    await expect(offline.get('/admin/me')).rejects.toEqual(new ApiError(0, 'offline', 'Can’t reach the Ekagram API'))

    const refused = createAdminApi('http://api.test', (async () =>
      json(403, { error: { code: 'forbidden', message: 'Admin access required' } })) as typeof fetch)
    refused.onStepUp(async () => true) // not a step-up refusal: no prompt
    await expect(refused.get('/admin/me')).rejects.toMatchObject({ status: 403, code: 'forbidden' })
  })
})
