/** Turns the Room Lights form into the `homeassistant` integration's stored config. */
import { encryptSecret, LIGHT_EVENTS, normaliseLightsSettings } from '@streamtool/shared';

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};

export function lightsConfigFromForm(
  form: FormData,
  existing: Record<string, unknown>,
): Record<string, unknown> {
  const rules = Object.fromEntries(
    Object.keys(LIGHT_EVENTS).map((key) => [
      key,
      {
        enabled: form.get(`${key}_enabled`) === 'on',
        colour: form.get(`${key}_colour`),
        brightness: form.get(`${key}_brightness`),
        mode: form.get(`${key}_mode`),
        seconds: form.get(`${key}_seconds`),
      },
    ]),
  );
  const settings = normaliseLightsSettings({
    url: form.get('url'),
    entities: form.getAll('entities'),
    rules,
    commandEnabled: form.get('commandEnabled') === 'on',
    commandSeconds: form.get('commandSeconds'),
  });
  if (settings.url && !/^https?:\/\//.test(settings.url)) settings.url = '';

  const typed = String(form.get('accessToken') ?? '').trim();
  // The saved token belongs to the server it was entered for; it is never sent to another one.
  const kept =
    originOf(settings.url) === originOf(String(existing.url ?? ''))
      ? String(existing.accessToken ?? '')
      : '';
  return { ...settings, accessToken: typed ? encryptSecret(typed) : kept };
}
