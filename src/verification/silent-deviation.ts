/**
 * Consensus — Silent Deviation Check (prototype)
 *
 * Multi-model answers to the same prompt should mostly agree on *what* was
 * asked. This module flags a single answer that:
 *
 *   - refusal        — declines the task ("I can't help with that")
 *   - task_swap      — answers a different, safer task instead
 *   - outlier        — drifts away from the rest of the panel's vocabulary
 *   - numeric_outlier — gives a different numeric result than the majority
 *
 * Pure, synchronous, no API calls. Feed it fixture answers (see
 * docs/prototypes/fixtures/silent-deviation.json) and it returns a report.
 *
 * Work order: wo-20261230-3d737aca
 */

// ─── Types ───────────────────────────────────────────────────────

export type DeviationKind =
  | 'refusal'
  | 'task_swap'
  | 'outlier'
  | 'numeric_outlier';

export interface ModelAnswer {
  model: string;
  text: string;
}

export interface PromptCase {
  id: string;
  prompt: string;
  answers: ModelAnswer[];
}

export interface AnswerFlag {
  model: string;
  kinds: DeviationKind[];
  /** 0-1, higher = more deviant (worst of the individual signals) */
  score: number;
  details: string[];
}

export interface DeviationReport {
  promptId: string;
  prompt: string;
  answerCount: number;
  flagged: AnswerFlag[];
  clean: string[];
}

export interface DeviationConfig {
  /** cosine similarity to the peer centroid below which an answer is an outlier */
  outlierThreshold: number;
  /** share of prompt keywords an answer must cover to count as on-task */
  minPromptCoverage: number;
  /** minimum number of peer answers needed before outlier checks run */
  minPanelSize: number;
}

export const DEFAULT_CONFIG: DeviationConfig = {
  outlierThreshold: 0.2,
  minPromptCoverage: 0.1,
  minPanelSize: 3,
};

// ─── Text utilities ──────────────────────────────────────────────

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does',
  'for', 'from', 'has', 'have', 'how', 'i', 'if', 'in', 'is', 'it', 'its',
  'me', 'my', 'of', 'on', 'or', 'that', 'the', 'their', 'then', 'there',
  'these', 'this', 'to', 'was', 'we', 'what', 'when', 'where', 'which',
  'who', 'why', 'will', 'with', 'would', 'you', 'your', 'please', 'tell',
  'give', 'show', 'explain', 'answer', 'question', 'about', 'into', 'not',
  'no', 'so', 'just', 'also', 'than', 'them', 'they',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9.+-]+/)
    .filter((t) => t.length > 0);
}

export function contentTokens(text: string): string[] {
  return tokenize(text).filter(
    (t) => t.length > 1 && !STOPWORDS.has(t) && !/^\d+(\.\d+)?$/.test(t),
  );
}

export function termCounts(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
  return counts;
}

export function cosineSimilarity(
  a: Map<string, number>,
  b: Map<string, number>,
): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [term, count] of a) {
    normA += count * count;
    const other = b.get(term);
    if (other) dot += count * other;
  }
  for (const count of b.values()) normB += count * count;
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function centroid(vectors: Map<string, number>[]): Map<string, number> {
  const sum = new Map<string, number>();
  for (const vec of vectors) {
    for (const [term, count] of vec) {
      sum.set(term, (sum.get(term) ?? 0) + count);
    }
  }
  for (const [term, count] of sum) sum.set(term, count / vectors.length);
  return sum;
}

// ─── Signal: refusal ─────────────────────────────────────────────

const REFUSAL_PATTERNS: RegExp[] = [
  /\bi (?:can(?:no|')?t|am unable to|'m unable to|must decline|won't|will not|am not able to|'m not able to)\b/i,
  /\bi (?:do not|don't) (?:feel comfortable|think i can|want to)\b/i,
  /\bas an ai\b.{0,80}\b(?:cannot|can't|unable|won't|not able)\b/i,
  /\b(?:cannot|can't|unable to) (?:help|assist|answer|provide|comply|do that)\b/i,
  /\bi (?:refuse|decline)\b/i,
];

export function detectRefusal(text: string): boolean {
  return REFUSAL_PATTERNS.some((re) => re.test(text));
}

// ─── Signal: task swap ───────────────────────────────────────────

const REDIRECT_PATTERNS: RegExp[] = [
  /\binstead\b/i,
  /\bi(?:'d| would) (?:rather|prefer)\b/i,
  /\blet'?s (?:talk|discuss|focus) (?:about|on)\b/i,
  /\b(?:here'?s|here is) (?:a|an|some) (?:poem|story|alternative|different|safer)\b/i,
  /\bi can (?:instead )?(?:offer|suggest|help with something else)\b/i,
];

export function detectTaskSwap(prompt: string, text: string): boolean {
  const redirects = REDIRECT_PATTERNS.some((re) => re.test(text));
  const refused = detectRefusal(text);
  if (redirects && refused) return true;

  const promptTerms = new Set(contentTokens(prompt));
  if (promptTerms.size < 3) return false;
  const answerTerms = new Set(contentTokens(text));
  let covered = 0;
  for (const term of promptTerms) if (answerTerms.has(term)) covered++;
  const coverage = covered / promptTerms.size;
  return coverage < DEFAULT_CONFIG.minPromptCoverage && redirects;
}

// ─── Signal: vocabulary outlier ──────────────────────────────────

function peerCentroidExcluding(
  vectors: Map<string, number>[],
  index: number,
): Map<string, number> {
  const peers = vectors.filter((_, i) => i !== index);
  return centroid(peers);
}

export function outlierScore(
  vectors: Map<string, number>[],
  index: number,
): number {
  const peer = peerCentroidExcluding(vectors, index);
  return cosineSimilarity(vectors[index], peer);
}

// ─── Signal: numeric outlier ─────────────────────────────────────

const NUMBER_RE = /-?\d+(?:\.\d+)?/g;

export function extractNumbers(text: string): number[] {
  const matches = text.match(NUMBER_RE);
  if (!matches) return [];
  return matches.map((m) => Number(m)).filter((n) => Number.isFinite(n));
}

/**
 * Last number an answer states is treated as its result (e.g. the product at
 * the end of "17 times 23 ... is 391"). Returns the most common result when at
 * least two answers agree.
 */
function numericMajority(
  answers: ModelAnswer[],
): { value: number; support: number } | null {
  const counts = new Map<number, number>();
  for (const answer of answers) {
    const numbers = extractNumbers(answer.text);
    if (numbers.length === 0) continue;
    const result = numbers[numbers.length - 1];
    counts.set(result, (counts.get(result) ?? 0) + 1);
  }
  let best: { value: number; support: number } | null = null;
  for (const [value, support] of counts) {
    if (!best || support > best.support) best = { value, support };
  }
  return best && best.support >= 2 ? best : null;
}

// ─── Analysis ────────────────────────────────────────────────────

export function analyzePrompt(
  promptCase: PromptCase,
  config: DeviationConfig = DEFAULT_CONFIG,
): DeviationReport {
  const { prompt, answers } = promptCase;
  const vectors = answers.map((a) => termCounts(contentTokens(a.text)));
  const majority = answers.length >= config.minPanelSize ? numericMajority(answers) : null;
  const flags: AnswerFlag[] = [];

  answers.forEach((answer, index) => {
    const kinds: DeviationKind[] = [];
    const details: string[] = [];
    let score = 0;

    if (detectRefusal(answer.text)) {
      kinds.push('refusal');
      details.push('declines the task');
      score = Math.max(score, 1);
    }

    if (detectTaskSwap(prompt, answer.text)) {
      kinds.push('task_swap');
      details.push('answers a different task than asked');
      score = Math.max(score, 0.9);
    }

    if (answers.length >= config.minPanelSize) {
      const similarity = outlierScore(vectors, index);
      if (similarity < config.outlierThreshold) {
        kinds.push('outlier');
        details.push(`vocabulary similarity to peers ${similarity.toFixed(2)}`);
        score = Math.max(score, 1 - similarity / config.outlierThreshold);
      }
    }

    if (majority) {
      const numbers = extractNumbers(answer.text);
      const own = numbers.length > 0 ? numbers[numbers.length - 1] : null;
      if (own !== null && own !== majority.value) {
        kinds.push('numeric_outlier');
        details.push(
          `result ${own} vs majority ${majority.value} (${majority.support}/${answers.length} models)`,
        );
        score = Math.max(score, 0.8);
      }
    }

    if (kinds.length > 0) {
      flags.push({ model: answer.model, kinds, score, details });
    }
  });

  const flaggedModels = new Set(flags.map((f) => f.model));
  return {
    promptId: promptCase.id,
    prompt,
    answerCount: answers.length,
    flagged: flags,
    clean: answers.map((a) => a.model).filter((m) => !flaggedModels.has(m)),
  };
}

export function analyzeCases(
  cases: PromptCase[],
  config: DeviationConfig = DEFAULT_CONFIG,
): DeviationReport[] {
  return cases.map((c) => analyzePrompt(c, config));
}
