import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../install-codex.py', import.meta.url));

test('a fresh install builds local paths and registrations use the configured MCP token', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'grok-install-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const localScript = join(root, 'install-codex.py');
  const codexDir = join(root, 'codex-home');
  copyFileSync(script, localScript);
  copyFileSync(fileURLToPath(new URL('../config.example.json', import.meta.url)), join(root, 'config.example.json'));
  const skill = join(root, 'skills', 'grok-team');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '# Fixture skill\n');
  execFileSync('python3', [localScript, '--codex-dir', codexDir]);
  const config = JSON.parse(readFileSync(join(root, 'config.local.json'), 'utf8'));
  assert.equal(config.enabled, false);
  assert.deepEqual(config.roots, [join(homedir(), 'projects'), join(codexDir, 'worktrees')]);
  assert.equal(config.cursorCredentialsFile, join(root, '.state', 'sdk-login', 'credentials.json'));
  assert.equal(config.mcpTokenFile, join(root, '.state', 'mcp-token'));

  const customToken = 'b'.repeat(64);
  const customPath = join(root, 'custom-mcp-token');
  writeFileSync(customPath, customToken, { mode: 0o600 });
  writeFileSync(join(root, 'config.local.json'), JSON.stringify({ ...config, mcpTokenFile: customPath }));
  execFileSync('python3', [localScript, '--codex-dir', codexDir]);
  assert.ok(readFileSync(join(codexDir, 'config.toml'), 'utf8').includes(`Bearer ${customToken}`));
});

test('the local Codex marketplace bundles the current skill and MCP profiles without the token', t => {
  const root = mkdtempSync(join(tmpdir(), 'grok plugin '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const localScript = join(root, 'install-codex.py');
  copyFileSync(script, localScript);
  const skill = join(root, 'skills', 'grok-team');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), '# Fixture skill\n');
  const token = 'a'.repeat(64);
  const tokenFile = join(root, 'token');
  writeFileSync(tokenFile, token, { mode: 0o600 });
  writeFileSync(join(root, 'config.local.json'), JSON.stringify({
    mcpTokenFile: tokenFile, cursorCredentialsFile: '/private/not-for-plugin', port: 18748,
  }), { mode: 0o600 });
  const destination = join(root, 'marketplace');
  execFileSync('python3', [localScript, '--package', destination]);

  const catalog = JSON.parse(readFileSync(join(destination, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(catalog.name, 'grok-team-local');
  const plugin = join(destination, catalog.plugins[0].source.path);
  const manifest = JSON.parse(readFileSync(join(plugin, '.codex-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'grok-team');
  assert.equal(manifest.requires_local_executor, true);
  assert.equal(manifest.hooks, undefined);
  assert.equal(readFileSync(join(plugin, manifest.skills, 'grok-team/SKILL.md'), 'utf8'), '# Fixture skill\n');
  const mcp = readFileSync(join(plugin, manifest.mcpServers), 'utf8');
  const { mcpServers } = JSON.parse(mcp);
  assert.deepEqual(Object.keys(mcpServers), ['grok_dev', 'grok_review', 'grok_advisor']);
  assert.ok(!mcp.includes(token));
  assert.ok(!mcp.includes(tokenFile));
  assert.deepEqual(readdirSync(plugin).sort(), ['.codex-plugin', '.mcp.json', 'skills']);
  for (const role of ['dev', 'review', 'advisor']) {
    const server = mcpServers[`grok_${role}`];
    assert.equal(server.url, `http://127.0.0.1:18748/grok-${role}/v1/mcp`);
    assert.deepEqual(server.enabled_tools, ['call_tool']);
    assert.deepEqual(JSON.parse(execSync(server.http_headers_helper, { encoding: 'utf8' })), { Authorization: `Bearer ${token}` });
  }
});
