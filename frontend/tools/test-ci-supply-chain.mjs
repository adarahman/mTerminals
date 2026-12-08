import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const workflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
const dependabot = fs.readFileSync(path.join(root, '.github/dependabot.yml'), 'utf8');

const actionUses = [...workflow.matchAll(/uses:\s*([^\s#]+)/g)].map(match => match[1]);
assert.ok(actionUses.length >= 7, 'expected every external action use to be visible to the contract');
for (const action of actionUses) {
  assert.match(action, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, `${action} must use an immutable full SHA`);
}
assert.doesNotMatch(workflow, /uses:\s*[^\s#]+@v\d+/, 'floating major action tags are forbidden');
assert.match(workflow, /npm audit --audit-level=high/);
assert.match(workflow, /python -m pip_audit --local/);
assert.match(workflow, /python -m pip check/);
for (const ecosystem of ['github-actions', 'npm', 'pip']) {
  assert.ok(dependabot.includes(`package-ecosystem: ${ecosystem}`), `Dependabot must cover ${ecosystem}`);
}
assert.ok(dependabot.includes('directory: /frontend'), 'Dependabot must cover /frontend npm');
assert.ok(dependabot.includes('directory: /mobile'), 'Dependabot must cover /mobile npm');
assert.ok(!workflow.includes("python-version: '3.12'"), 'CI must align Python version to 3.13');
assert.ok(workflow.includes("python-version: '3.13'"), 'CI must pin Python 3.13');
assert.match(workflow, /python -m pytest --cov=\.[\s\S]*--cov-fail-under=\d+/);
assert.ok(workflow.includes('npm run test:theta-decay'), 'CI must run theta-decay contracts');
assert.ok(workflow.includes('npm run test:commodity-futures'), 'CI must run commodity-futures contracts');
assert.ok(workflow.includes('working-directory: mobile'), 'CI must validate mobile workspace');
assert.ok(workflow.includes('npm run lint') && workflow.includes('npm run typecheck') && workflow.includes('npm run build:web'), 'CI mobile job must run lint, typecheck, and build:web');
assert.ok(workflow.includes('node tools/check-frontend-quality.mjs'), 'CI must enforce frontend ESLint and JSDoc checkJs validation');
assert.ok(fs.existsSync(path.join(root, 'frontend/eslint.config.mjs')), 'frontend/eslint.config.mjs must exist');
assert.ok(fs.existsSync(path.join(root, 'frontend/tsconfig.json')), 'frontend/tsconfig.json must exist');
assert.ok(fs.existsSync(path.join(root, 'frontend/package-lock.json')), 'frontend/package-lock.json must exist');
assert.ok(fs.existsSync(path.join(root, 'mobile/package-lock.json')), 'mobile/package-lock.json must exist');

const e2eSpec = fs.readFileSync(path.join(root, 'frontend/e2e/dashboard-critical.spec.mjs'), 'utf8');
assert.ok(!e2eSpec.includes('waitForTimeout('), 'E2E suite must use DOM/state assertions instead of fixed waitForTimeout sleeps');
const playwrightConfig = fs.readFileSync(path.join(root, 'frontend/playwright.config.mjs'), 'utf8');
assert.ok(playwrightConfig.includes("'firefox'") && playwrightConfig.includes("'webkit'"), 'Playwright config must include Firefox and WebKit projects');
assert.ok(workflow.includes('chromium firefox webkit'), 'CI E2E job must install Chromium, Firefox, and WebKit');

console.log('PASS  All external GitHub Actions are pinned to full commit SHAs');
console.log('PASS  Frontend and backend vulnerability audits are CI gates');
console.log('PASS  Dependabot covers Actions, frontend/mobile npm, and Python dependencies');
console.log('PASS  CI aligns Python 3.13, enforces pytest-cov, runs omitted contracts, and gates mobile');
console.log('PASS  Playwright E2E tests use deterministic state/DOM assertions without fixed sleeps');
console.log('\n5/5 CI supply-chain checks passed.');
