'use client';

import { useState } from 'react';
import { ActionForm } from '@/components/ActionForm';
import { newPlayerToken } from '@/lib/now-playing-actions';

/** The token is readable only right after it is made; afterwards just "set" or "not set". */
export function PlayerToken({ isSet }: { isSet: boolean }) {
  const [token, setToken] = useState('');

  return (
    <ActionForm
      action={async () => {
        setToken(await newPlayerToken());
      }}
    >
      <div className="field">
        <label htmlFor="np_token">Player token</label>
        {token ? (
          <>
            <input id="np_token" readOnly value={token} />
            <div className="hint">Copy it now: it is not shown again.</div>
          </>
        ) : (
          <div id="np_token">
            <span className="pill">{isSet ? 'set' : 'not set'}</span>
          </div>
        )}
      </div>
      <button type="submit" className="btn">
        New token
      </button>
    </ActionForm>
  );
}
