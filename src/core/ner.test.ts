import { describe, expect, it } from 'vitest';
import { aggregateBioTokens, chunkText, computeTokenOffsets, mergeChunkEntities, mapNerEntitiesToSpans, NER_CONFIDENCE_THRESHOLD, type NerEntity, type RawNerToken } from './ner';
import { nerCoverage } from './nerWindows';
import { RUNG } from './types';
import { arbitrateSpans } from './span';

describe('aggregateBioTokens', () => {
  it('merges a B-/I- run of the same type into one entity', () => {
    const text = 'Clara Vance works here';
    const tokens: RawNerToken[] = [
      { word: 'Clara', score: 0.99, entity: 'B-PER', index: 0, start: 0, end: 5 },
      { word: 'Vance', score: 0.97, entity: 'I-PER', index: 1, start: 6, end: 11 },
      { word: 'works', score: 0.99, entity: 'O', index: 2, start: 12, end: 17 },
    ];
    const entities = aggregateBioTokens(tokens, text);
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ entityGroup: 'PER', start: 0, end: 11, text: 'Clara Vance' });
    expect(entities[0].score).toBeCloseTo(0.98, 5);
  });

  // Live bug 2026-09-26: "Souto" split as "So" + "##uto", the continuation
  // tagged O, and the entity ended mid-word ("Daniel Couso So"), beating the
  // regex's correct full-name span in arbitration.
  it('never ends an entity mid-word when a continuation piece is tagged O', () => {
    const text = 'con Daniel Couso Souto ayer';
    const tokens: RawNerToken[] = [
      { word: 'Daniel', score: 0.99, entity: 'B-PER', index: 0, start: 4, end: 10 },
      { word: 'Couso', score: 0.98, entity: 'I-PER', index: 1, start: 11, end: 16 },
      { word: 'So', score: 0.9, entity: 'I-PER', index: 2, start: 17, end: 19 },
      { word: '##uto', score: 0.6, entity: 'O', index: 3, start: 19, end: 22 },
      { word: 'ayer', score: 0.99, entity: 'O', index: 4, start: 23, end: 27 },
    ];
    const entities = aggregateBioTokens(tokens, text);
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ start: 4, end: 22, text: 'Daniel Couso Souto' });
  });

  it('never starts an entity mid-word either', () => {
    const text = 'Souto firmó';
    const tokens: RawNerToken[] = [
      { word: 'So', score: 0.5, entity: 'O', index: 0, start: 0, end: 2 },
      { word: '##uto', score: 0.9, entity: 'B-PER', index: 1, start: 2, end: 5 },
    ];
    expect(aggregateBioTokens(tokens, text)[0]).toMatchObject({ start: 0, end: 5, text: 'Souto' });
  });

  it('starts a new entity on a new B- even of the same type with no O between', () => {
    const text = 'Ana Beatriz';
    const tokens: RawNerToken[] = [
      { word: 'Ana', score: 0.9, entity: 'B-PER', index: 0, start: 0, end: 3 },
      { word: 'Beatriz', score: 0.9, entity: 'B-PER', index: 1, start: 4, end: 11 },
    ];
    const entities = aggregateBioTokens(tokens, text);
    expect(entities).toHaveLength(2);
  });

  it('closes an entity on a token missing character offsets', () => {
    const text = 'Clara';
    const tokens: RawNerToken[] = [
      { word: 'Clara', score: 0.9, entity: 'B-PER', index: 0, start: 0, end: 5 },
      { word: '[SEP]', score: 0.5, entity: 'O', index: 1 },
    ];
    expect(aggregateBioTokens(tokens, text)).toHaveLength(1);
  });

  it('ignores O tokens entirely', () => {
    const tokens: RawNerToken[] = [{ word: 'the', score: 0.9, entity: 'O', index: 0, start: 0, end: 3 }];
    expect(aggregateBioTokens(tokens, 'the cat')).toHaveLength(0);
  });

  it('extends onto a "##" continuation even when the model re-tags it as a fresh B-', () => {
    // Observed live against bert-base-NER under transformers.js v4: "Acme"
    // came back as B-ORG "A", B-ORG "##c", I-ORG "##me" — a `##` token can
    // never start a new word, so it must still merge.
    const text = 'Acme Corp';
    const tokens: RawNerToken[] = [
      { word: 'A', score: 0.99, entity: 'B-ORG', index: 0, start: 0, end: 1 },
      { word: '##c', score: 0.9, entity: 'B-ORG', index: 1, start: 1, end: 2 },
      { word: '##me', score: 0.99, entity: 'I-ORG', index: 2, start: 2, end: 4 },
      { word: 'Corp', score: 0.99, entity: 'I-ORG', index: 3, start: 5, end: 9 },
    ];
    const entities = aggregateBioTokens(tokens, text);
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ entityGroup: 'ORG', start: 0, end: 9, text: 'Acme Corp' });
  });
});

describe('mapNerEntitiesToSpans', () => {
  // D6: a one-letter or initials-only entity ("G", "G.", "J. M.") is never a
  // maskable name on its own; masking it only leaves noise in the output.
  it.each(['G', 'G.', 'J. M.'])('drops the initials-only entity %s', (text) => {
    const entities: NerEntity[] = [{ entityGroup: 'PER', score: 0.95, start: 0, end: text.length, text }];
    expect(mapNerEntitiesToSpans(entities)).toEqual([]);
  });

  it('keeps a short but real name', () => {
    const entities: NerEntity[] = [{ entityGroup: 'PER', score: 0.95, start: 0, end: 3, text: 'Ana' }];
    expect(mapNerEntitiesToSpans(entities)).toHaveLength(1);
  });

  it('maps a PER entity to a NAME span', () => {
    const entities: NerEntity[] = [
      { entityGroup: 'PER', score: 0.97, start: 10, end: 21, text: 'Clara Vance' },
    ];
    const spans = mapNerEntitiesToSpans(entities);
    expect(spans).toEqual([
      { start: 10, end: 21, category: 'NAME', text: 'Clara Vance', confidence: 0.97, source: 'ner', model: 'Xenova/bert-base-NER', rung: RUNG.NER, enabled: true },
    ]);
  });

  it('maps an ORG entity to a COMPANY span', () => {
    const entities: NerEntity[] = [
      { entityGroup: 'ORG', score: 0.91, start: 0, end: 6, text: 'Acme' },
    ];
    const spans = mapNerEntitiesToSpans(entities);
    expect(spans[0]).toMatchObject({ category: 'COMPANY', source: 'ner' });
  });

  it('flags (disables) a hit below the confidence threshold instead of dropping it', () => {
    const entities: NerEntity[] = [
      { entityGroup: 'PER', score: 0.5, start: 0, end: 5, text: 'Mario' },
    ];
    const spans = mapNerEntitiesToSpans(entities);
    expect(spans).toHaveLength(1);
    expect(spans[0].enabled).toBe(false);
  });

  it('enables a hit exactly at the threshold', () => {
    const entities: NerEntity[] = [
      { entityGroup: 'PER', score: NER_CONFIDENCE_THRESHOLD, start: 0, end: 5, text: 'Mario' },
    ];
    expect(mapNerEntitiesToSpans(entities)[0].enabled).toBe(true);
  });

  it('maps LOC and GPE to LOCATION while dropping MISC', () => {
    const entities: NerEntity[] = [
      { entityGroup: 'LOC', score: 0.99, start: 0, end: 6, text: 'Madrid' },
      { entityGroup: 'GPE', score: 0.99, start: 10, end: 15, text: 'Spain' },
      { entityGroup: 'MISC', score: 0.99, start: 20, end: 26, text: 'Fiesta' },
    ];
    expect(mapNerEntitiesToSpans(entities).map(({ category, text }) => [category, text]))
      .toEqual([['LOCATION', 'Madrid'], ['LOCATION', 'Spain']]);
  });
});

describe('computeTokenOffsets', () => {
  // transformers.js v4's TokenClassificationPipeline stopped returning
  // start/end at all (upstream TODO) — this reconstructs them from `word`
  // by walking the original text in order, so aggregateBioTokens keeps
  // working unmodified against real model output.
  it('assigns offsets to plain whole-word tokens in sequence', () => {
    const text = 'John Smith works at Acme';
    const tokens: RawNerToken[] = [
      { word: 'John', score: 0.99, entity: 'B-PER', index: 0 },
      { word: 'Smith', score: 0.99, entity: 'I-PER', index: 1 },
      { word: 'works', score: 0.9, entity: 'O', index: 2 },
    ];
    const withOffsets = computeTokenOffsets(tokens, text);
    expect(withOffsets[0]).toMatchObject({ start: 0, end: 4 });
    expect(withOffsets[1]).toMatchObject({ start: 5, end: 10 });
    expect(withOffsets[2]).toMatchObject({ start: 11, end: 16 });
  });

  it('merges a "##" wordpiece continuation onto the immediately preceding offset', () => {
    const text = 'Acme Corp';
    const tokens: RawNerToken[] = [
      { word: 'A', score: 0.9, entity: 'B-ORG', index: 0 },
      { word: '##c', score: 0.9, entity: 'B-ORG', index: 1 },
      { word: '##me', score: 0.9, entity: 'I-ORG', index: 2 },
      { word: 'Corp', score: 0.9, entity: 'I-ORG', index: 3 },
    ];
    const withOffsets = computeTokenOffsets(tokens, text);
    expect(withOffsets).toMatchObject([
      { start: 0, end: 1 },
      { start: 1, end: 2 },
      { start: 2, end: 4 },
      { start: 5, end: 9 },
    ]);
  });

  it('round-trips through aggregateBioTokens to produce a whole entity', () => {
    const text = 'John Smith works at Acme Corp and his email is john.smith@example.com.';
    const tokens: RawNerToken[] = [
      { word: 'John', score: 0.999, entity: 'B-PER', index: 0 },
      { word: 'Smith', score: 0.999, entity: 'I-PER', index: 1 },
      { word: 'works', score: 0.99, entity: 'O', index: 2 },
      { word: 'at', score: 0.99, entity: 'O', index: 3 },
      { word: 'A', score: 0.999, entity: 'B-ORG', index: 4 },
      { word: '##c', score: 0.9, entity: 'B-ORG', index: 5 },
      { word: '##me', score: 0.999, entity: 'I-ORG', index: 6 },
      { word: 'Corp', score: 0.999, entity: 'I-ORG', index: 7 },
    ];
    const entities = aggregateBioTokens(computeTokenOffsets(tokens, text), text);
    expect(entities).toMatchObject([
      { entityGroup: 'PER', text: 'John Smith' },
      { entityGroup: 'ORG', text: 'Acme Corp' },
    ]);
  });

  it('leaves a token unresolved (no start/end) when its word cannot be found from the cursor', () => {
    const text = 'John Smith';
    const tokens: RawNerToken[] = [
      { word: 'John', score: 0.9, entity: 'B-PER', index: 0 },
      { word: 'Xyz', score: 0.9, entity: 'I-PER', index: 1 },
    ];
    const withOffsets = computeTokenOffsets(tokens, text);
    expect(withOffsets[0]).toMatchObject({ start: 0, end: 4 });
    expect(withOffsets[1].start).toBeUndefined();
    expect(withOffsets[1].end).toBeUndefined();
  });

  it('skips a same-letter, wrong-case match in an intervening dropped word (real model quirk)', () => {
    // ignore_labels: ['O'] (the pipeline default) drops non-entity tokens
    // entirely, so there is no token for "works"/"at" to advance the
    // cursor past them — a naive case-insensitive search for "A" would
    // otherwise match the "a" inside "at" before reaching "Acme".
    const text = 'John Smith works at Acme Corp';
    const tokens: RawNerToken[] = [
      { word: 'John', score: 0.99, entity: 'B-PER', index: 0 },
      { word: 'Smith', score: 0.99, entity: 'I-PER', index: 1 },
      { word: 'A', score: 0.99, entity: 'B-ORG', index: 2 },
      { word: '##c', score: 0.9, entity: 'B-ORG', index: 3 },
      { word: '##me', score: 0.99, entity: 'I-ORG', index: 4 },
      { word: 'Corp', score: 0.99, entity: 'I-ORG', index: 5 },
    ];
    const withOffsets = computeTokenOffsets(tokens, text);
    expect(withOffsets[2]).toMatchObject({ start: 20, end: 21 });
    const entities = aggregateBioTokens(withOffsets, text);
    expect(entities).toMatchObject([
      { entityGroup: 'PER', text: 'John Smith' },
      { entityGroup: 'ORG', text: 'Acme Corp' },
    ]);
  });

  it('matches case-insensitively, since decode() can differ in case from the source text', () => {
    const text = 'MARIA GARCIA';
    const tokens: RawNerToken[] = [{ word: 'Maria', score: 0.9, entity: 'B-PER', index: 0 }];
    expect(computeTokenOffsets(tokens, text)[0]).toMatchObject({ start: 0, end: 5 });
  });

  it('does not regress the cursor when a token is skipped, so a later duplicate word still resolves', () => {
    const text = 'Smith met Smith';
    const tokens: RawNerToken[] = [
      { word: 'Smith', score: 0.9, entity: 'B-PER', index: 0 },
      { word: 'Nope', score: 0.9, entity: 'O', index: 1 },
      { word: 'Smith', score: 0.9, entity: 'B-PER', index: 2 },
    ];
    const withOffsets = computeTokenOffsets(tokens, text);
    expect(withOffsets[0]).toMatchObject({ start: 0, end: 5 });
    expect(withOffsets[2]).toMatchObject({ start: 10, end: 15 });
  });
});

describe('token alignment with retained non-entity tokens', () => {
  const tok = (word: string, entity: string, index: number): RawNerToken => ({ word, score: 0.95, entity, index });

  it('anchors a repeated word to its own occurrence', () => {
    const text = 'May is a month. May arrived.';
    const tokens = [tok('May', 'O', 1), tok('is', 'O', 2), tok('a', 'O', 3), tok('month', 'O', 4), tok('.', 'O', 5),
      tok('May', 'B-PER', 6), tok('arrived', 'O', 7), tok('.', 'O', 8)];
    const entities = aggregateBioTokens(computeTokenOffsets(tokens, text), text);
    expect(entities).toMatchObject([{ entityGroup: 'PER', start: 16, end: 19 }]);
  });

  it('does not join entities separated by skipped tokens', () => {
    const text = 'Alice met Bob';
    const tokens = [tok('Alice', 'B-PER', 1), tok('Bob', 'I-PER', 4)];
    const entities = aggregateBioTokens(computeTokenOffsets(tokens, text), text);
    expect(entities.map((entity) => entity.text)).toEqual(['Alice', 'Bob']);
  });

  it('keeps accented and combining-mark words aligned', () => {
    const text = 'Señor Núñez vive en Málaga';
    const tokens = [tok('Señor', 'O', 1), tok('Núñez', 'B-PER', 2), tok('vive', 'O', 3), tok('en', 'O', 4), tok('Málaga', 'B-LOC', 5)];
    const entities = aggregateBioTokens(computeTokenOffsets(tokens, text), text);
    expect(entities.map((entity) => entity.text)).toEqual(['Núñez', 'Málaga']);
  });
});

describe('low-confidence arbitration', () => {
  it('lets an enabled heuristic keep a span a low-confidence model hit overlaps', () => {
    const text = 'Contact Mario Rossi now';
    const model = mapNerEntitiesToSpans([{ entityGroup: 'ORG', score: 0.3, start: 8, end: 13, text: 'Mario' }]);
    const heuristic = { start: 8, end: 19, category: 'NAME' as const, text: 'Mario Rossi', confidence: 0.7, source: 'regex' as const, rung: RUNG.NAME };
    const accepted = arbitrateSpans([...model, heuristic]);
    expect(text.slice(accepted[0].start, accepted[0].end)).toBe('Mario Rossi');
    expect(accepted).toHaveLength(1);
  });
});

describe('sentencepiece-style tokens', () => {
  const tok = (word: string, entity: string, index: number): RawNerToken => ({ word, score: 0.95, entity, index });

  it('aligns leading-space words and digit-by-digit identifiers', () => {
    const text = 'Soy María Fernández, DNI 12345678Z.';
    const tokens = [tok(' Soy', 'O', 1), tok(' María', 'B-GIVEN_NAME', 2), tok(' Fernández', 'B-SURNAME', 3), tok(',', 'O', 4), tok(' DNI', 'O', 5),
      tok(' ', 'O', 6), tok('1', 'B-GOVERNMENT_ID', 7), tok('2', 'I-GOVERNMENT_ID', 8), tok('3', 'I-GOVERNMENT_ID', 9), tok('4', 'I-GOVERNMENT_ID', 10),
      tok('5', 'I-GOVERNMENT_ID', 11), tok('6', 'I-GOVERNMENT_ID', 12), tok('7', 'I-GOVERNMENT_ID', 13), tok('8', 'I-GOVERNMENT_ID', 14), tok('Z', 'I-GOVERNMENT_ID', 15)];
    const entities = aggregateBioTokens(computeTokenOffsets(tokens, text), text);
    expect(entities.map((e) => [e.entityGroup, e.text])).toEqual([['GIVEN_NAME', 'María'], ['SURNAME', 'Fernández'], ['GOVERNMENT_ID', '12345678Z']]);
  });

  it('keeps an entity whole across a whitespace-only token', () => {
    const text = 'Calle Mayor 12';
    const tokens = [tok(' Calle', 'B-STREET_ADDRESS', 1), tok(' Mayor', 'I-STREET_ADDRESS', 2), tok(' ', 'I-STREET_ADDRESS', 3),
      tok('1', 'I-STREET_ADDRESS', 4), tok('2', 'I-STREET_ADDRESS', 5)];
    expect(aggregateBioTokens(computeTokenOffsets(tokens, text), text).map((e) => e.text)).toEqual(['Calle Mayor 12']);
  });
});

// M06-02: the model only saw the first ~512 tokens of a document.
describe('chunkText', () => {
  const words = Array.from({ length: 600 }, (_, i) => `palabra${i}`).join(' ');

  it('keeps short text whole', () => {
    expect(chunkText('Ana Lema vive en Lugo.')).toEqual([{ start: 0, text: 'Ana Lema vive en Lugo.' }]);
  });

  it('covers every character with overlapping windows cut on whitespace', () => {
    const chunks = chunkText(words, 800, 150);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(800);
      expect(words.slice(c.start, c.start + c.text.length)).toBe(c.text);
      expect(c.start === 0 || /\s/.test(words[c.start - 1])).toBe(true);
    }
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].start).toBeLessThan(chunks[i - 1].start + chunks[i - 1].text.length);
    }
    const last = chunks.at(-1)!;
    expect(last.start + last.text.length).toBe(words.length);
  });

  it('terminates on text without whitespace', () => {
    const blob = 'x'.repeat(5000);
    const chunks = chunkText(blob, 800, 150);
    expect(chunks.map((c) => c.text).join('')).toBe(blob);
  });
});

describe('mergeChunkEntities', () => {
  const e = (start: number, end: number, score = 0.9, text = 'x'): NerEntity => ({ entityGroup: 'PER', score, start, end, text });

  it('shifts offsets and keeps the longer of overlapping hits', () => {
    const merged = mergeChunkEntities([
      { start: 0, entities: [e(10, 14), e(790, 795)] },
      { start: 650, entities: [e(140, 152), e(400, 410)] },
    ]);
    expect(merged.map((x) => [x.start, x.end])).toEqual([[10, 14], [790, 802], [1050, 1060]]);
  });

  it('keeps the higher score for the same span', () => {
    const merged = mergeChunkEntities([{ start: 0, entities: [e(5, 9, 0.7)] }, { start: 0, entities: [e(5, 9, 0.95)] }]);
    expect(merged).toHaveLength(1);
    expect(merged[0].score).toBe(0.95);
  });
});

describe('chunkText over a long document', () => {
  it('produces windows that cover a 500,000-character text fully', () => {
    const text = Array.from({ length: 30_000 }, (_, i) => `Ana Lema vive en Lugo ${i}.`).join(' ').slice(0, 500_000);
    const chunks = chunkText(text);
    const windows = chunks.map((c) => ({ start: c.start, end: c.start + c.text.length }));
    const coverage = nerCoverage(text.length, windows);
    expect(text.length).toBe(500_000);
    expect(coverage).toMatchObject({ complete: true });
  });
});
