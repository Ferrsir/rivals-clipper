/**
 * Owner-only CLI: publish (or withdraw) the private-beta installer that testers get from the in-app updater.
 * Run on the server host as the user the service runs as:
 *   node dist-server/server/src/publish-beta.js --installer /path/SixStack-Beta-Setup-0.5.2-beta.6.exe --notes "What changed"
 *   node dist-server/server/src/publish-beta.js --status | --unpublish
 * The data directory comes from COMMUNITY_DATA_DIR (same as the service) or --data-dir. See docs/community/beta-updates.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { BETA_INSTALLER_NAME } from '../../src/shared/beta-update';
import { BetaUpdateStore } from './beta-updates';

export interface CliOutput { log(line: string): void }

function parse(argv: string[]) {
  const o: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument ${a}`);
    const key = a.slice(2);
    if (['status', 'unpublish', 'allow-older', 'help'].includes(key)) o[key] = true;
    else if (['installer', 'version', 'notes', 'notes-file', 'data-dir'].includes(key)) { const v = argv[++i]; if (v === undefined) throw new Error(`--${key} needs a value`); o[key] = v; }
    else throw new Error(`Unknown option --${a.slice(2)}`);
  }
  return o;
}

export async function publishBetaCli(argv: string[], env: NodeJS.ProcessEnv, out: CliOutput = console): Promise<number> {
  const o = parse(argv);
  if (o.help || !argv.length) { out.log('Usage: publish-beta --installer <SixStack-Beta-Setup-X.exe> [--version X] [--notes "text" | --notes-file file] [--allow-older] [--data-dir dir]\n       publish-beta --status | --unpublish'); return argv.length ? 0 : 1; }
  const dataDir = String(o['data-dir'] ?? env.COMMUNITY_DATA_DIR ?? '');
  if (!dataDir) throw new Error('Set COMMUNITY_DATA_DIR or pass --data-dir (the same directory the community service uses).');
  const store = new BetaUpdateStore(path.resolve(dataDir));
  if (o.status) {
    const m = store.current();
    out.log(m ? `Published: ${m.version}  ${m.size} bytes  sha256 ${m.sha256}  (${new Date(m.publishedAt).toISOString()})` : 'No beta update is published.');
    return 0;
  }
  if (o.unpublish) { store.unpublish(); out.log('Beta update withdrawn. Testers will see nothing newer.'); return 0; }
  const installer = String(o.installer ?? '');
  if (!installer) throw new Error('--installer <file> is required.');
  const base = path.basename(installer);
  // Only the beta workflow's own installer (#79: SixStack-Beta-Setup-<version>.exe). A stable RivalsClipper-Setup-*.exe has a
  // different app identity and would install beside the beta, so a renamed or stable file is refused rather than relabelled.
  const version = BETA_INSTALLER_NAME.exec(base)?.[1];
  if (!version) throw new Error(`${base} is not named SixStack-Beta-Setup-<version>.exe. Publish the installer from the decrypted beta artifact without renaming it.`);
  if (o.version !== undefined && o.version !== version) throw new Error(`--version ${String(o.version)} does not match the version in the file name (${version}).`);
  const notes = o['notes-file'] ? fs.readFileSync(String(o['notes-file']), 'utf8') : String(o.notes ?? '');
  const m = await store.publishFile(installer, { version, notes, allowOlder: o['allow-older'] === true });
  out.log(`Published ${m.version}: ${m.size} bytes, sha256 ${m.sha256}. Signed-in testers will be offered it on their next check.`);
  return 0;
}

if (require.main === module) {
  publishBetaCli(process.argv.slice(2), process.env).then((code) => process.exit(code), (e) => { console.error(`Error: ${(e as Error).message}`); process.exit(1); });
}
