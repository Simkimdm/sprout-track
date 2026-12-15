/**
 * Common pediatric medicines and supplements.
 * Names only (INN / medical terms, kept in English like CHILDHOOD_VACCINES) —
 * no dosages, indications, or medical advice. Used purely as autocomplete
 * suggestions when naming a medicine in the family's own list.
 */
export const COMMON_MEDICINES = [
  // Pain & fever
  'Ibuprofen',
  'Paracetamol (Acetaminophen)',

  // Allergy / antihistamines
  'Cetirizine',
  'Desloratadine',
  'Dimetinden',
  'Loratadine',

  // Gastrointestinal
  'Oral rehydration salts (ORS)',
  'Simeticon',
  'Zinc (oral)',

  // Cold / nasal
  'Sodium chloride nasal spray',
  'Xylometazoline nasal spray',

  // Skin & wound care
  'Dexpanthenol ointment',
  'Hydrocortisone 1% cream',
  'Octenidine antiseptic',
  'Sunscreen SPF 50+',
  'Teething gel',

  // Other
  'Nystatin oral suspension',
] as const;

export const COMMON_SUPPLEMENTS = [
  'Folic acid',
  'Iron',
  'Magnesium',
  'Multivitamin',
  'Omega-3 (DHA/EPA)',
  'Probiotics',
  'Vitamin D',
  'Vitamin D + K',
  'Vitamin K (Phytomenadione)',
  'Zinc',
] as const;

export type MedicineName = typeof COMMON_MEDICINES[number];
export type SupplementName = typeof COMMON_SUPPLEMENTS[number];

/**
 * Build the sorted, deduplicated suggestion list for the medicine name input:
 * the static common-names list combined with names already used by the family.
 */
export function buildNameSuggestions(
  base: readonly string[],
  existingNames: readonly string[] = [],
): string[] {
  return Array.from(new Set([...base, ...existingNames])).sort((a, b) =>
    a.localeCompare(b),
  );
}
