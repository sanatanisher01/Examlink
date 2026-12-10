import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const assets = Object.fromEntries(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/camera.js', 'camera.js', 'text/javascript; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
  ['/embed.js', 'embed.js', 'text/javascript; charset=utf-8'],
  ['/android/ExamLink-Android.apk', 'ExamLink-Android.apk', 'application/vnd.android.package-archive'],
].map(async ([route, name, type]) => [route, { type, bytes: (await readFile(`assets/${name}`)).toString('base64') }])));
await writeFile('worker/generated-assets.mjs', `export default ${JSON.stringify(assets)};\n`);
const migrations = (await readdir('drizzle')).filter(file=>/^\d{4}_.+\.sql$/.test(file)).sort();
const migrationStatements = await Promise.all(migrations.map(async file=>({
  file, statements:(await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').map(sql=>sql.trim()).filter(Boolean),
})));
await writeFile('server/generated-migrations.mjs', `export default ${JSON.stringify(migrationStatements)};\n`);
await mkdir('dist/server', { recursive: true });
await build({ entryPoints: ['worker/index.js'], outfile: 'dist/server/index.js', bundle: true,
  platform: 'browser', format: 'esm', target: 'es2022', conditions: ['worker', 'browser'] });
