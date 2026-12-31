import { POKEBALLS } from '@streamtool/shared';
import { redirect } from 'next/navigation';
import { getCurrentUserRole } from '@/lib/authz';
import { overlayPublicUrl, overlaysApi } from '@/lib/overlays';
import { type PartySlot, PokemonPicker } from './PokemonPicker';
import { type SavedSet, SavedSets } from './SavedSets';

interface Pokemon {
  id: number;
  name: string;
}

export default async function PokeballPage() {
  // Same gate as the Overlays page: the browser source URL below carries OVERLAYS_TOKEN.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let species: Pokemon[] = [];
  let party: PartySlot[] = [];
  let sets: SavedSet[] = [];
  let error: string | null = null;
  try {
    const [list, state, saved] = await Promise.all([
      overlaysApi.get<Pokemon[]>('/overlays/pokeball/species'),
      overlaysApi.get<{ party: PartySlot[] }>('/overlays/pokeball/state'),
      overlaysApi.get<SavedSet[]>('/overlays/pokeball/sets'),
    ]);
    species = list;
    party = state.party;
    sets = saved;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the overlays service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Pokeball</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Six places. Pick one, then its kind of ball and its Pokemon. The overlay lines them up to
          fit the browser source: wide for a row, tall for a stack. Browser source:{' '}
          <code className="mono">{overlayPublicUrl('/overlays/pokeball')}</code>
        </p>
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}
        <div className="section">
          <div className="section-head">
            <h2>Saved sets</h2>
            <span className="meta">{sets.length} saved</span>
          </div>
          <SavedSets sets={sets} partyEmpty={!party.some((s) => s.pokemon)} />
        </div>
        <div className="section">
          <div className="section-head">
            <h2>Party</h2>
            <span className="meta">{party.filter((s) => s.pokemon).length} of 6 out</span>
          </div>
          <PokemonPicker species={species} party={party} balls={POKEBALLS} />
        </div>
      </div>
    </>
  );
}
