import { describe, it, expect } from 'vitest';
import { sentenceCount, sentenceViolations } from '../sentences.js';

describe('sentenceCount', () => {
  it('counts sentences ended by a period, question or exclamation mark', () => {
    expect(sentenceCount('One. Two? Three!')).toBe(3);
  });
  it('never splits a decimal, an amount with cents or 59½', () => {
    expect(sentenceCount('It earns 5.5% and costs $1,234.56 a month.')).toBe(1);
    expect(sentenceCount('At 59½ you can draw it.')).toBe(1);
  });
  it('never splits an abbreviation', () => {
    expect(sentenceCount('Use a Roth, e.g. a Roth IRA, in the U.S. now.')).toBe(1);
    expect(sentenceCount('Stocks vs. bonds, i.e. growth vs. safety.')).toBe(1);
  });
  it('ends a sentence at a stop inside a closing quote or bracket', () => {
    expect(sentenceCount('They said "pay the card." Then invest.')).toBe(2);
    expect(sentenceCount('Pay the card (the 24.99% one.) Then invest.')).toBe(2);
  });
  it('reads etc. as an abbreviation only before a lower-case word', () => {
    expect(sentenceCount('Cards, loans, etc. are paid first.')).toBe(1);
    expect(sentenceCount('Pay cards, loans, etc. Then invest.')).toBe(2);
  });
  it('counts a last sentence with no stop, and nothing in empty text', () => {
    expect(sentenceCount('One. Two')).toBe(2);
    expect(sentenceCount('  ')).toBe(0);
  });
});

describe('sentenceViolations', () => {
  const five = 'One. Two. Three. Four. Five.';
  it('names each field over the limit', () => {
    expect(sentenceViolations({ summary: five, focus: 'One. Two.' })).toEqual(['summary has 5 sentences. Write at most 4.']);
  });
  it('passes four, and honours another limit', () => {
    expect(sentenceViolations({ summary: 'One. Two. Three. Four.' })).toEqual([]);
    expect(sentenceViolations({ why: 'One. Two.' }, 1)).toEqual(['why has 2 sentences. Write at most 1.']);
  });
});
