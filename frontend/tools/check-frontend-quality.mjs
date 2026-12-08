import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { transform } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(root, '..');

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles = [
  ...walkFiles(path.join(root, 'Dashboard'), ['.js', '.mjs']),
  ...walkFiles(path.join(root, 'PriceChart'), ['.js', '.mjs']),
  ...walkFiles(path.join(root, 'shared'), ['.js', '.mjs']),
  ...walkFiles(path.join(root, 'tools'), ['.mjs']),
  path.join(root, 'build.mjs'),
  path.join(root, 'gen_html.mjs'),
];

for (const file of sourceFiles) {
  const code = fs.readFileSync(file, 'utf8');
  await transform(code, { loader: 'js', sourcefile: path.relative(root, file) });
}
console.log(`PASS  esbuild syntax validation (${sourceFiles.length} frontend files)`);

const eslintBin = path.join(repoRoot, 'mobile/node_modules/.bin/eslint');
const tscBin = path.join(repoRoot, 'mobile/node_modules/.bin/tsc');

const runTool = (bin, args, label) => {
  if (!fs.existsSync(bin)) {
    throw new Error(`${label} binary not found at ${path.relative(repoRoot, bin)}`);
  }
  execFileSync(bin, args, { cwd: root, stdio: 'inherit' });
  console.log(`PASS  ${label}`);
};

if (fs.existsSync(eslintBin) && fs.existsSync(tscBin)) {
  runTool(
    eslintBin,
    ['--config', 'eslint.config.mjs', 'shared/modules', 'build.mjs', 'gen_html.mjs', 'tools'],
    'frontend ESLint validation',
  );
  runTool(tscBin, ['-p', 'tsconfig.json'], 'frontend JSDoc/checkJs validation');
} else {
  console.log('SKIP  ESLint/tsc binary not installed locally under mobile/node_modules');
}
