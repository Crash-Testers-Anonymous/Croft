'use client';

import { ActionForm } from '@/components/ActionForm';
import { saveRafflePollAliases } from '@/lib/settings-actions';

export function RafflePollAliasForm({
  raffleEnterAliases,
  pollVoteAliases,
}: {
  raffleEnterAliases: string[];
  pollVoteAliases: string[];
}) {
  return (
    <ActionForm action={saveRafflePollAliases} className="form-card">
      <div className="field-row">
        <div className="field">
          <label htmlFor="f_raffleAliases">Raffle entry aliases</label>
          <input
            id="f_raffleAliases"
            name="raffleEnterAliases"
            defaultValue={raffleEnterAliases.join(', ')}
            placeholder="enter, ticket"
          />
          <div className="hint">Comma-separated list. First alias is what the bot announces.</div>
        </div>
        <div className="field">
          <label htmlFor="f_pollAliases">Poll vote aliases</label>
          <input
            id="f_pollAliases"
            name="pollVoteAliases"
            defaultValue={pollVoteAliases.join(', ')}
            placeholder="vote, poll"
          />
          <div className="hint">Comma-separated list. Voting still requires a number argument.</div>
        </div>
      </div>
      <button type="submit" className="btn primary">
        Save aliases
      </button>
    </ActionForm>
  );
}
