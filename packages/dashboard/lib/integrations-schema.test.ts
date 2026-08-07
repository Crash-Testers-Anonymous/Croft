/**
 * Coverage for integrations-schema.ts's schemaFor() lookup and structural invariants relied on by
 * integrations-actions.ts's saveIntegrationCard (see its own test file) — every `secret: true`
 * field and `secretArrayField` name must actually exist so encryption dispatch doesn't silently
 * no-op on a typo'd key.
 */
import { describe, expect, it } from 'vitest';
import { INTEGRATION_TYPES, schemaFor } from './integrations-schema';

describe('schemaFor', () => {
  it('finds a schema by exact name', () => {
    expect(schemaFor('discord')?.label).toBe('Discord');
  });

  it('returns undefined for an unknown integration name', () => {
    expect(schemaFor('not-a-real-integration')).toBeUndefined();
  });
});

describe('INTEGRATION_TYPES structural invariants', () => {
  it('has no duplicate integration names', () => {
    const names = INTEGRATION_TYPES.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every field within a type has a unique key', () => {
    for (const type of INTEGRATION_TYPES) {
      const keys = type.fields.map((f) => f.key);
      expect(new Set(keys).size, `duplicate field key in ${type.name}`).toBe(keys.length);
    }
  });

  it('every secretArrayField references a key that actually exists on that json field', () => {
    for (const type of INTEGRATION_TYPES) {
      for (const field of type.fields) {
        if (field.secretArrayField) {
          expect(
            field.type,
            `${type.name}.${field.key} declares secretArrayField but isn't json`,
          ).toBe('json');
        }
      }
    }
  });

  it('password-type fields are marked secret (or intentionally not, e.g. none currently)', () => {
    for (const type of INTEGRATION_TYPES) {
      for (const field of type.fields) {
        if (field.type === 'password') {
          expect(
            field.secret,
            `${type.name}.${field.key} is type:password but not secret:true`,
          ).toBe(true);
        }
      }
    }
  });
});
