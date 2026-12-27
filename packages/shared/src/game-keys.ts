/**
 * The only keys the key press helper can ever press: single keys that games use. No Alt, Ctrl, Cmd,
 * Windows, Delete, Enter or function keys, so no shortcut, chat line or shell command can be made
 * from them. packages/electron-overlay/src/key-helper.ts has its own copy, because the helper must
 * not trust the server for this; a test keeps the two equal.
 */
export const ALLOWED_GAME_KEYS: readonly string[] = [
  ...'abcdefghijklmnopqrstuvwxyz',
  ...'0123456789',
  'space',
  'shift',
  'tab',
  'escape',
  'up',
  'down',
  'left',
  'right',
];

export const MAX_KEY_HOLD_MS = 30_000;
