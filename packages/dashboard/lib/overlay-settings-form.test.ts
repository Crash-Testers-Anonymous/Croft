import { describe, expect, it } from 'vitest';
import { parseSettingsForm } from './overlay-settings-form';

describe('parseSettingsForm', () => {
  it('types each value from the schema', () => {
    const form = new FormData();
    form.set('title', 'Hello');
    form.set('seconds', '7');
    form.set('debug', 'on');
    form.set('ignore', 'a\n\n b \r\n');
    expect(
      parseSettingsForm(
        [
          { key: 'title', type: 'text' },
          { key: 'seconds', type: 'number' },
          { key: 'debug', type: 'switch' },
          { key: 'other', type: 'switch' },
          { key: 'ignore', type: 'list' },
        ],
        form,
      ),
    ).toEqual({ title: 'Hello', seconds: 7, debug: true, other: false, ignore: ['a', 'b'] });
  });

  it('puts an emptied number field back to its default', () => {
    const form = new FormData();
    form.set('seconds', ' ');
    form.set('zero', '0');
    const number = (key: string) => ({ key, type: 'number' as const, default: 8 });
    expect(parseSettingsForm([number('seconds'), number('zero')], form)).toEqual({
      seconds: 8,
      zero: 0,
    });
  });
});
