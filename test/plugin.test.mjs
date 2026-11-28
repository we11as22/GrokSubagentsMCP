import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../install-codex.py', import.meta.url));

test('the Git marketplace reaches a separately configured local MCP without bundling credentials', t => {
  const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'grok backend ')));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const localScript = join(checkout, 'install-codex.py');
  const codexDir = join(checkout, '.codex');
  const env = { ...process.env, HOME: checkout };
  copyFileSync(script, localScript);
  copyFileSync(new URL('../config.example.json', import.meta.url), join(checkout, 'config.example.json'));

  execFileSync('python3', [localScript, '--marketplace'], { env });

  const config = JSON.parse(readFileSync(join(checkout, 'config.local.json'), 'utf8'));
  assert.equal(config.port, 18747);
  assert.deepEqual(readdirSync(codexDir), ['grok-team']);
  const token = readFileSync(config.mcpTokenFile, 'utf8').trim();
  const catalog = JSON.parse(readFileSync(new URL('../.agents/plugins/marketplace.json', import.meta.url), 'utf8'));
  assert.equal(catalog.name, 'grok-subagents');
  const plugin = fileURLToPath(new URL(`../${catalog.plugins[0].source.path}/`, import.meta.url));
  const manifest = JSON.parse(readFileSync(join(plugin, '.codex-plugin/plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'grok-team');
  assert.equal(manifest.requires_local_executor, true);
  assert.match(readFileSync(join(plugin, manifest.skills, 'grok-team/SKILL.md'), 'utf8'), /name: grok-team/);
  assert.deepEqual(readdirSync(plugin).sort(), ['.codex-plugin', '.mcp.json', 'skills']);
  const mcp = readFileSync(join(plugin, manifest.mcpServers), 'utf8');
  assert.ok(!mcp.includes(token));
  const { mcpServers } = JSON.parse(mcp);
  assert.deepEqual(Object.keys(mcpServers), ['grok_dev', 'grok_review', 'grok_advisor']);
  for (const role of ['dev', 'review', 'advisor']) {
    const server = mcpServers[`grok_${role}`];
    assert.equal(server.url, `http://127.0.0.1:18747/grok-${role}/v1/mcp`);
    assert.deepEqual(server.enabled_tools, ['call_tool']);
    assert.deepEqual(JSON.parse(execSync(server.http_headers_helper, { encoding: 'utf8', env })), {
      Authorization: `Bearer ${token}`,
    });
  }

  writeFileSync(join(checkout, 'config.local.json'), JSON.stringify({ ...config, port: 18748 }));
  assert.throws(() => execFileSync('python3', [localScript, '--marketplace'], {
    stdio: 'pipe',
    env,
  }), /18747/);
});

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
  const settings = join(codexDir, 'config.toml');
  const directConfig = readFileSync(settings, 'utf8');
  assert.ok(directConfig.includes(`Bearer ${customToken}`));

  const otherConfig = '[mcp_servers.other]\ncommand = "other-server"\n';
  writeFileSync(settings, otherConfig + directConfig.trimStart());
  execFileSync('python3', [localScript, '--detach-direct', '--codex-dir', codexDir]);
  assert.equal(readFileSync(settings, 'utf8'), otherConfig);
  assert.deepEqual(readdirSync(join(codexDir, 'skills')), []);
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
