// Prints a Markdown table from a Vitest json-summary report, for $GITHUB_STEP_SUMMARY.
//   node scripts/coverage-summary.mjs <coverage-summary.json> <title>
import { readFileSync } from 'node:fs'

const [file, title = 'Coverage'] = process.argv.slice(2)
const { total } = JSON.parse(readFileSync(file, 'utf8'))
const rows = ['statements', 'branches', 'functions', 'lines'].map((metric) => {
  const { pct, covered, total: count } = total[metric]
  return `| ${metric[0].toUpperCase()}${metric.slice(1)} | ${pct}% | ${covered} / ${count} |`
})
console.log([`### ${title}`, '', '| | Covered | |', '|---|---:|---:|', ...rows].join('\n'))
