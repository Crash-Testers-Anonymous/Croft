/** Turns a submitted settings form back into typed values, driven by the overlay's own schema. */
export interface FormField {
  key: string;
  type: 'text' | 'number' | 'colour' | 'choice' | 'switch' | 'list' | 'file';
  /** What an emptied number field goes back to. */
  default?: unknown;
}

export function parseSettingsForm(
  schema: FormField[],
  formData: FormData,
): Record<string, unknown> {
  return Object.fromEntries(
    schema.map(({ key, type, default: fallback }) => {
      const raw = String(formData.get(key) ?? '');
      if (type === 'number') return [key, raw.trim() === '' ? fallback : Number(raw)];
      if (type === 'switch') return [key, formData.get(key) !== null];
      if (type === 'list') {
        const entries = raw.split('\n').map((line) => line.trim());
        return [key, entries.filter(Boolean)];
      }
      return [key, raw];
    }),
  );
}
