/** Turns a submitted settings form back into typed values, driven by the overlay's own schema. */
export interface FormField {
  key: string;
  type: 'text' | 'number' | 'colour' | 'choice' | 'switch' | 'list' | 'file';
}

export function parseSettingsForm(
  schema: FormField[],
  formData: FormData,
): Record<string, unknown> {
  return Object.fromEntries(
    schema.map(({ key, type }) => {
      const raw = String(formData.get(key) ?? '');
      if (type === 'number') return [key, raw.trim() === '' ? null : Number(raw)];
      if (type === 'switch') return [key, formData.get(key) !== null];
      if (type === 'list') {
        const entries = raw.split('\n').map((line) => line.trim());
        return [key, entries.filter(Boolean)];
      }
      return [key, raw];
    }),
  );
}
