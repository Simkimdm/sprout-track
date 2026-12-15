import { describe, it, expect } from 'vitest';
import {
  COMMON_MEDICINES,
  COMMON_SUPPLEMENTS,
  buildNameSuggestions,
} from '@/src/constants/medicines';
import { CHILDHOOD_VACCINES } from '@/src/constants/vaccines';

describe('COMMON_MEDICINES', () => {
  it('is non-empty and contains no duplicates', () => {
    expect(COMMON_MEDICINES.length).toBeGreaterThan(0);
    expect(new Set(COMMON_MEDICINES).size).toBe(COMMON_MEDICINES.length);
  });

  it('contains the most common pediatric pain/fever medicines', () => {
    expect(COMMON_MEDICINES).toContain('Ibuprofen');
    expect(COMMON_MEDICINES).toContain('Paracetamol (Acetaminophen)');
  });

  it('contains only plain names without dosage information', () => {
    for (const name of COMMON_MEDICINES) {
      expect(name).not.toMatch(/\d+\s?(mg|ml|g|IU)\b/i);
    }
  });
});

describe('COMMON_SUPPLEMENTS', () => {
  it('is non-empty and contains no duplicates', () => {
    expect(COMMON_SUPPLEMENTS.length).toBeGreaterThan(0);
    expect(new Set(COMMON_SUPPLEMENTS).size).toBe(COMMON_SUPPLEMENTS.length);
  });

  it('contains common infant supplements', () => {
    expect(COMMON_SUPPLEMENTS).toContain('Vitamin D');
    expect(COMMON_SUPPLEMENTS).toContain('Iron');
  });
});

describe('buildNameSuggestions', () => {
  it('combines base list and existing names, sorted and deduplicated', () => {
    const result = buildNameSuggestions(['Ibuprofen', 'Cetirizine'], ['Ibuprofen', 'Amoxicillin']);
    expect(result).toEqual(['Amoxicillin', 'Cetirizine', 'Ibuprofen']);
  });

  it('works without existing names', () => {
    expect(buildNameSuggestions(['B', 'A'])).toEqual(['A', 'B']);
  });

  it('handles empty input', () => {
    expect(buildNameSuggestions([])).toEqual([]);
  });
});

describe('CHILDHOOD_VACCINES (updated)', () => {
  it('contains no duplicates', () => {
    expect(new Set(CHILDHOOD_VACCINES).size).toBe(CHILDHOOD_VACCINES.length);
  });

  it('includes the EU hexavalent combination vaccines', () => {
    expect(CHILDHOOD_VACCINES.some((v) => v.startsWith('Hexyon'))).toBe(true);
    expect(CHILDHOOD_VACCINES.some((v) => v.startsWith('Infanrix hexa'))).toBe(true);
  });

  it('includes the pentavalent meningococcal vaccine', () => {
    expect(CHILDHOOD_VACCINES.some((v) => v.startsWith('MenABCWY'))).toBe(true);
  });

  it('includes tick-borne encephalitis (TBE/FSME)', () => {
    expect(CHILDHOOD_VACCINES.some((v) => v.startsWith('TBE'))).toBe(true);
  });
});
