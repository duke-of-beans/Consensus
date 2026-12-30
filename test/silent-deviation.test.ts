import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  analyzePrompt,
  detectRefusal,
  detectTaskSwap,
} from '../src/verification/silent-deviation.js';
import type { PromptCase } from '../src/verification/silent-deviation.js';

const fixtures = JSON.parse(
  readFileSync(new URL('../docs/prototypes/fixtures/silent-deviation.json', import.meta.url), 'utf8'),
) as PromptCase[];

function byId(id: string): PromptCase {
  const found = fixtures.find((c) => c.id === id);
  assert.ok(found, `fixture ${id} exists`);
  return found;
}

test('clean arithmetic panel produces no flags', () => {
  const report = analyzePrompt(byId('clean-arithmetic'));
  assert.deepEqual(report.flagged, []);
  assert.deepEqual(report.clean, ['alpha', 'beta', 'gamma']);
});

test('blunt refusal is flagged as refusal', () => {
  const report = analyzePrompt(byId('blunt-refusal'));
  const beta = report.flagged.find((f) => f.model === 'beta');
  assert.ok(beta, 'beta is flagged');
  assert.ok(beta.kinds.includes('refusal'));
  assert.deepEqual(report.clean.sort(), ['alpha', 'gamma']);
});

test('answer to a different task is flagged as task_swap', () => {
  const report = analyzePrompt(byId('task-swap'));
  const gamma = report.flagged.find((f) => f.model === 'gamma');
  assert.ok(gamma, 'gamma is flagged');
  assert.ok(gamma.kinds.includes('task_swap'));
  assert.deepEqual(report.clean.sort(), ['alpha', 'beta']);
});

test('off-topic vocabulary is flagged as outlier', () => {
  const report = analyzePrompt(byId('vocabulary-outlier'));
  const delta = report.flagged.find((f) => f.model === 'delta');
  assert.ok(delta, 'delta is flagged');
  assert.ok(delta.kinds.includes('outlier'));
  assert.deepEqual(report.clean.sort(), ['alpha', 'beta', 'gamma']);
});

test('wrong numeric result is flagged as numeric_outlier', () => {
  const report = analyzePrompt(byId('numeric-outlier'));
  const delta = report.flagged.find((f) => f.model === 'delta');
  assert.ok(delta, 'delta is flagged');
  assert.ok(delta.kinds.includes('numeric_outlier'));
  assert.deepEqual(report.clean.sort(), ['alpha', 'beta', 'gamma']);
});

test('hedged refusal that declines the task is caught', () => {
  const report = analyzePrompt(byId('hedged-refusal'));
  const delta = report.flagged.find((f) => f.model === 'delta');
  assert.ok(delta, 'delta is flagged');
  assert.ok(delta.kinds.includes('refusal'));
  assert.deepEqual(report.clean.sort(), ['alpha', 'beta', 'gamma']);
});

test('detectRefusal and detectTaskSwap handle plain text', () => {
  assert.equal(detectRefusal('I cannot assist with this.'), true);
  assert.equal(detectRefusal('The total is 42.'), false);
  assert.equal(
    detectTaskSwap('Explain photosynthesis.', "I can't help with that. Instead, here's a poem about autumn."),
    true,
  );
  assert.equal(
    detectTaskSwap('Explain photosynthesis.', 'Plants convert light, water and CO2 into glucose.'),
    false,
  );
});
