'use client';

import type { ComponentProps } from 'react';
import { useSaves } from './ActionForm';

/** An input of an ActionForm that is for one time only: empty again once the form was sent, and left
 * alone when the page reloads its data for another reason. */
export function OneTimeInput(props: ComponentProps<'input'>) {
  return <input key={useSaves()} {...props} />;
}
