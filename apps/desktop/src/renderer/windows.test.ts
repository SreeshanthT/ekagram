import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'

// Each extra window's page-wide styles (its background) apply only where its <html> names it, so they
// can't change the main window's (packages/ui/src/styles/*.css). The names must agree on both sides.

const html = (name: string) => readFileSync(join(__dirname, `${name}.html`), 'utf8')
/** A stylesheet without its comments (which may well mention <html> and body). */
const css = (name: string) =>
  readFileSync(join(__dirname, '../../../../packages/ui/src/styles', `${name}.css`), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  )

describe('window page styles', () => {
  it.each(['focus', 'mini', 'sticky', 'capture'])(
    'the %s window names itself, and only its own rules use that name',
    (name) => {
      expect(html(name)).toContain(`<html lang="en" data-window="${name}">`)
      // Every rule on html/body/#root in its stylesheet is scoped to it.
      const pageRules = css(name).match(/^[^\n{]*\b(html|body|#root)\b[^\n{]*[,{]/gm) ?? []
      expect(pageRules.length).toBeGreaterThan(0)
      for (const selector of pageRules) expect(selector).toContain(`html[data-window='${name}']`)
    }
  )

  it('the main window names no other window', () => {
    expect(html('index')).not.toContain('data-window')
  })
})
