import type { DetectedLanguage } from './langDetect';
import { DEFAULT_PROFILE, type DetectionProfile } from './packs/profile';
import { DEFAULT_CATEGORY_SETTINGS, isCategoryOn, type CategorySettings } from './categories';
import { applyDictionary } from './dictionary';
import { runAllDetectors } from './detectors';
import { BERT_LABEL_MAP, mapNerEntitiesToSpans, type NerEntity, type NerLabelMap } from './ner';
import { runDetectionPipeline, type PipelineResult } from './pipeline';
import type { CustomDictionaryRule, DetectedSpan } from './types';

// P11: a dictionary rule is skipped outright when its category is off (the
// same category applyDictionary would mint). NER can't be told to skip a
// category, so its spans are dropped by category after the model has run.
const ruleCategory = (rule: CustomDictionaryRule): string =>
  rule.replacementType === 'CATEGORY' && rule.targetCategory ? rule.targetCategory : 'CUSTOM';

const dictionarySpans = (text: string, rules: CustomDictionaryRule[], settings: CategorySettings): DetectedSpan[] =>
  applyDictionary(text, rules.filter((rule) => isCategoryOn(settings, ruleCategory(rule))));

/**
 * Orchestrates dictionary → regex candidates through the §4a ladder.
 * Dictionary spans enter at top priority, so an overlapping regex hit is
 * dropped whole rather than partially applied.
 */
export const anonymize = (
  text: string,
  rules: CustomDictionaryRule[],
  settings: CategorySettings = DEFAULT_CATEGORY_SETTINGS,
  manualSpans: DetectedSpan[] = [],
  profile: DetectionProfile | readonly DetectedLanguage[] = DEFAULT_PROFILE,
): PipelineResult => {
  const candidates = [...manualSpans, ...dictionarySpans(text, rules, settings), ...runAllDetectors(text, settings, profile)];
  return runDetectionPipeline(text, candidates);
};

/**
 * P7d: same orchestration, plus NER spans from the opt-in worker
 * (src/workers/ner.worker.ts). Takes already-run entities rather than
 * running the model itself, so this — the part that actually decides how
 * NER results are merged into the §4a ladder — is fully unit-testable
 * without ever loading transformers.js or an ONNX model.
 */
/**
 * Drops each model span that lies strictly inside a longer, enabled rule span.
 * Arbitration drops a losing span whole, so a short model hit ("Brais") that
 * outranked the rule's longer NAME ("Brais Taboada Lema") left the rest of the
 * name in clear text. A model span with the same or wider bounds still wins.
 */
export const dropNerSpansInsideRuleSpans = (nerSpans: DetectedSpan[], ruleSpans: DetectedSpan[]): DetectedSpan[] => {
  const rules = ruleSpans.filter((span) => !span.shield && span.enabled !== false).sort((a, b) => a.start - b.start);
  if (!rules.length) return nerSpans;
  // maxEnd[i]: the furthest end among rules[0..i], so containment is a binary search.
  const maxEnd: number[] = [];
  for (const [i, span] of rules.entries()) maxEnd.push(Math.max(span.end, i ? maxEnd[i - 1] : 0));
  // Index of the last rule whose start is < start (strict) or <= start.
  const lastBefore = (start: number, inclusive: boolean): number => {
    let lo = 0;
    let hi = rules.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (inclusive ? rules[mid].start <= start : rules[mid].start < start) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };
  return nerSpans.filter((span) => {
    const startsAtOrBefore = lastBefore(span.start, true);
    const startsBefore = lastBefore(span.start, false);
    const inside = (startsAtOrBefore >= 0 && maxEnd[startsAtOrBefore] > span.end)
      || (startsBefore >= 0 && maxEnd[startsBefore] >= span.end);
    return !inside;
  });
};

export const anonymizeWithNer = (
  text: string,
  rules: CustomDictionaryRule[],
  nerEntities: NerEntity[],
  settings: CategorySettings = DEFAULT_CATEGORY_SETTINGS,
  manualSpans: DetectedSpan[] = [],
  profile: DetectionProfile | readonly DetectedLanguage[] = DEFAULT_PROFILE,
  model: string | { id: string; labelMap: NerLabelMap; thresholds: Readonly<Record<string, number>> } = 'Xenova/bert-base-NER',
): PipelineResult => {
  const spec = typeof model === 'string' ? { id: model, labelMap: BERT_LABEL_MAP, thresholds: {} } : model;
  const ruleCandidates = [
    ...manualSpans,
    ...dictionarySpans(text, rules, settings),
    ...runAllDetectors(text, settings, profile),
  ];
  const nerSpans = mapNerEntitiesToSpans(nerEntities, spec.id, spec.labelMap, spec.thresholds, text).filter((span) => isCategoryOn(settings, span.category));
  return runDetectionPipeline(text, [...ruleCandidates, ...dropNerSpansInsideRuleSpans(nerSpans, ruleCandidates)]);
};
