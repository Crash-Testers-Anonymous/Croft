/**
 * Every ball a Pokemon can be caught in, in any of the games. The ids are PokeAPI's item names,
 * which its pictures are filed under; `stream` is this overlay's own drawn ball.
 */
export interface PokeballKind {
  id: string;
  name: string;
  group: string;
}

const kinds = (group: string, ids: string): PokeballKind[] =>
  ids.split(' ').map((id) => ({
    id: `${id}-ball`,
    name: `${id === 'poke' ? 'Poké' : id.charAt(0).toUpperCase() + id.slice(1)} Ball`,
    group,
  }));

export const POKEBALLS: readonly PokeballKind[] = [
  { id: 'stream', name: 'Stream Ball', group: 'Yours' },
  ...kinds('Standard', 'poke great ultra master safari sport park'),
  ...kinds(
    'Special',
    'premier luxury heal quick dusk timer repeat net nest dive cherish dream beast',
  ),
  ...kinds('Apricorn', 'fast level lure heavy love friend moon'),
  // Legends: Arceus has its own versions; PokeAPI files them under "la".
  ...kinds('Hisui', 'poke great ultra feather wing jet heavy leaden gigaton origin strange').map(
    (b) => ({ ...b, id: `la${b.id}` }),
  ),
];
