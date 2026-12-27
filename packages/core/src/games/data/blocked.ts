/**
 * Five-letter words the word game never accepts or draws: slurs, hate words, sexual violence and
 * explicit sexual or profane words. Made by matching the whole word list against two block lists,
 * LDNOOBW (CC BY 4.0,
 * https://github.com/LDNOOBW/List-of-Dirty-Naughty-Obscene-and-Otherwise-Bad-Words) and cuss
 * (MIT, https://github.com/words/cuss), with their plurals and verb forms, then reviewing the
 * matches: ordinary words they also flag were kept, and slurs they miss were added.
 *
 * In rot13 so that the words are not sitting here in the clear.
 */
const ENCODED = `
nohfr nefrf nffrf ovgpu obpur obare obbof obbol obbgl ohfgl puvax puhtf pbpxf pbbyl pbbaf
pencf phagf qntbf qnexl qvpxf qvpxl qvxrq qvxre qvxrf qvxrl qvyqb qvaxf qbatf qlxrq qlxrf
qlxrl snttl sntva sntbg snegf sngfb srpny srprf shpxf tvzcf tvzcl tbbxf tbbxl tblvz tebcr
tlcfl unqwv unwvf unwwv unbyr urorf ubzbf ubaxl ubeal ulzra wrjrq wvunq wvfzf xnsve xvxrf
xvaxf xvaxl xenhg yrmml yvzrl ylapu zvpxf zbatb zbeba anmvf abbxl ahqrf benyf cnqql cnafl
cnagl cravf cvzcf cbzzl cbbsf cbbsl cbeab cbeaf cbeal cevpx chorf chovp chffl dhrre encrq
encre encrf fnzob frzra funtf fuvgf fvffl fxrrg fyhgf fzhgf fcrez fcvpx fcvpf fcvxf fchax
fdhnj grngf gvggl gheqf ghful gjngf ihyin juber jhffl
`;

export const BLOCKED_WORDS: ReadonlySet<string> = new Set(
  ENCODED.trim()
    .split(/\s+/)
    .map((w) =>
      w.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97)),
    ),
);
