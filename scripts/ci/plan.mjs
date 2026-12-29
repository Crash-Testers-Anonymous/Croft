/** Works out what a CI run has to do, for .github/workflows/ci.yml: which images to build, and on
 * main also the version of the release. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REGISTRY = 'ghcr.io/crash-testers-anonymous';

/** A change to one of these is a change to every image. */
const SHARED = [
  '.dockerignore',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'packages/db',
  'packages/shared',
];
/** What an image is made of besides its own package. */
const EXTRA = { dashboard: ['docs'] };

const touches = (files, paths) =>
  files.some((file) => paths.some((path) => file === path || file.startsWith(`${path}/`)));

/** The services whose image has other contents than before. */
export const changedServices = (services, files) =>
  services.filter((name) =>
    touches(files, [...SHARED, `packages/${name}`, ...(EXTRA[name] ?? [])]),
  );

/** The images a release builds; the others keep the one they have. The dashboard is always built: it
 * shows the version. */
export const releasedServices = (services, changed, hasImage) =>
  services.filter((s) => s === 'dashboard' || changed.includes(s) || !hasImage(s));

/** The version after `previous`, from the subjects and bodies of the commits since (Conventional
 * Commits). null: nothing in there that people run. Before 1.0 a breaking change is a minor one. */
export function nextVersion(previous, commits, files, services) {
  const [major, minor, patch] = previous.slice(1).split('.').map(Number);
  const breaking = commits.some(
    (c) => /^\w+(\([^)]*\))?!:/.test(c) || /^BREAKING CHANGE:/m.test(c),
  );
  const feature = commits.some((c) => /^feat(\([^)]*\))?:/.test(c));
  if (breaking && major > 0) return `v${major + 1}.0.0`;
  if (breaking || feature) return `v${major}.${minor + 1}.0`;
  const shipped = changedServices(services, files).length > 0;
  if (shipped || touches(files, ['helm', 'packages/electron-overlay'])) {
    return `v${major}.${minor}.${patch + 1}`;
  }
  return null;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const lines = (text) => text.split('\n').filter(Boolean);

/** Whether an image exists for both kinds of processor. */
export const forBothArchs = (manifest) =>
  ['amd64', 'arm64'].every((arch) =>
    manifest.manifests?.some((m) => m.platform?.architecture === arch),
  );

function published(service, version) {
  try {
    const image = `${REGISTRY}/croft-${service}:${version}`;
    return forBothArchs(
      JSON.parse(
        execFileSync('docker', ['manifest', 'inspect', image], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      ),
    );
  } catch {
    return false; // then it is built, also when the registry just did not answer
  }
}

function main() {
  const services = readdirSync('packages').filter((p) => existsSync(`packages/${p}/Dockerfile`));
  const release = process.env.RELEASE === 'true';
  // A pull request is checked out as its merge commit: the first parent is main.
  const previous = git('describe', '--tags', '--abbrev=0', '--match', 'v*');
  const base = release ? previous : 'HEAD^1';
  const files = lines(git('diff', '--name-only', '--no-renames', base, 'HEAD'));
  const commits = git('log', '--no-merges', '--format=%B%x00', `${base}..HEAD`)
    .split('\0')
    .map((c) => c.trim())
    .filter(Boolean);

  const version = release ? nextVersion(previous, commits, files, services) : null;
  const changed = changedServices(services, files);
  let build = release && !version ? [] : changed;
  if (version) build = releasedServices(services, changed, (s) => published(s, previous));
  const keep = version ? services.filter((s) => !build.includes(s)) : [];

  const out = { version: version ?? '', previous, build, keep };
  console.log(out);
  const value = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    Object.entries(out)
      .map(([k, v]) => `${k}=${value(v)}\n`)
      .join(''),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
