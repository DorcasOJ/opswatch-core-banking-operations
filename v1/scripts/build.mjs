// Bundles the React app into one self-contained page.
//   dist/index.html    served by the API server
//   dist/artifact.html the same page without the document skeleton, for static hosting of the demo
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const result = await build({
  entryPoints: ['web/main.tsx'], bundle: true, minify: true, write: false, format: 'iife',
  jsx: 'automatic', target: 'es2022', define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'none',
});
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = await readFile('web/styles.css', 'utf8');
const body = `<title>OpsWatch Banking Console</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&display=swap">
<style>${css}</style>
<div id="root"></div>
<!--mode-->
<script>${js}</script>
`;
await mkdir('dist', { recursive: true });
await writeFile('dist/artifact.html', body);
await writeFile('dist/index.html', `<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n${body}`);
console.log(`Built dist/index.html (${Math.round(body.length / 1024)} KB)`);
