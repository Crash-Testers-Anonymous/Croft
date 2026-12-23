import { redirect } from 'next/navigation';
import { getCurrentUserRole } from '@/lib/authz';
import { overlayPublicUrl, overlaysApi } from '@/lib/overlays';
import { PokemonPicker } from './PokemonPicker';

interface Pokemon {
  id: number;
  name: string;
}

export default async function PokeballPage() {
  // Same gate as the Overlays page: the browser source URL below carries OVERLAYS_TOKEN.
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let species: Pokemon[] = [];
  let active: Pokemon | null = null;
  let error: string | null = null;
  try {
    const [list, state] = await Promise.all([
      overlaysApi.get<Pokemon[]>('/overlays/pokeball/species'),
      overlaysApi.get<{ pokemon: Pokemon | null }>('/overlays/pokeball/state'),
    ]);
    species = list;
    active = state.pokemon;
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
          Pick the Pokemon the overlay shows. Browser source:{' '}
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
            <h2>Active</h2>
            <span className="meta">{active ? `#${active.id} ${active.name}` : 'in the ball'}</span>
          </div>
          <PokemonPicker species={species} activeId={active?.id ?? null} />
        </div>
      </div>
    </>
  );
}
