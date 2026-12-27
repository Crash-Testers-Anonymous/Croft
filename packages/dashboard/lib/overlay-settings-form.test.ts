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
});
