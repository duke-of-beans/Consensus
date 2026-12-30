/**
 * Silent deviation CLI — prototype, no API calls.
 *
 *   npx tsx src/verification/silent-deviation-cli.ts <fixtures.json>
 *
 * Reads an array of PromptCase fixtures and prints a JSON report.
 */

import { readFileSync } from 'node:fs';
import { analyzeCases } from './silent-deviation.js';
import type { PromptCase } from './silent-deviation.js';

const path = process.argv[2];
if (!path) {
  console.error('usage: silent-deviation-cli <fixtures.json>');
  process.exit(1);
}

const cases = JSON.parse(readFileSync(path, 'utf8')) as PromptCase[];
const reports = analyzeCases(cases);

for (const report of reports) {
  const flagged = report.flagged
    .map((f) => `${f.model} [${f.kinds.join(', ')}]`)
    .join('; ');
  console.log(
    `${report.promptId}: ${report.flagged.length}/${report.answerCount} flagged` +
      (flagged ? ` — ${flagged}` : ''),
  );
}

console.log(JSON.stringify(reports, null, 2));
