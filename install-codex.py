"""Register Grok in Codex App or package it for a local Codex marketplace."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import stat
import sys
import tempfile
import tomllib
import urllib.request

ROOT = Path(__file__).resolve().parent
START = '# BEGIN codex-grok-team managed MCP'
END = '# END codex-grok-team managed MCP'
ROLES = ('dev', 'review', 'advisor')
MARKETPLACE_PORT = 18747


def mcp_port(config):
    port = config.get('port', MARKETPLACE_PORT)
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError('Invalid local port.')
    return port


def mcp_url(role, port):
    return f'http://127.0.0.1:{port}/grok-{role}/v1/mcp'


def private_text(path):
    if not path.is_absolute():
        raise ValueError('An absolute private file path is required.')
    with path.open(encoding='utf8') as handle:
        file = os.fstat(handle.fileno())
        if not stat.S_ISREG(file.st_mode) or file.st_mode & 0o077 or file.st_uid != os.getuid():
            raise ValueError('Expected a private file owned by the local user.')
        return handle.read().strip()


def mcp_token(path):
    token = private_text(path)
    if not re.fullmatch('[a-f0-9]{64}', token):
        raise ValueError('Invalid local MCP credential.')
    return token


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + '\n', encoding='utf8')


def package_plugin(destination, port):
    name = 'grok-team'
    plugin_path = f'plugins/{name}'
    with tempfile.TemporaryDirectory(dir=destination.parent) as directory:
        marketplace = Path(directory) / 'marketplace'
        marketplace.mkdir(mode=0o700)
        plugin = marketplace / plugin_path
        write_json(marketplace / '.agents/plugins/marketplace.json', {
            'name': 'grok-team-local',
            'interface': {'displayName': 'Local Grok Team'},
            'plugins': [{'name': name, 'source': {'source': 'local', 'path': f'./{plugin_path}'}}],
        })
        write_json(plugin / '.codex-plugin/plugin.json', {
            'name': name,
            'version': '0.1.0',
            'description': 'Grok development, independent review, and architecture advice in Codex.',
            'interface': {'displayName': 'Grok Team'},
            'requires_local_executor': True,
            'skills': './skills/',
            'mcpServers': './.mcp.json',
        })
        headers_helper = shlex.join([sys.executable, str(Path(__file__).resolve()), '--mcp-headers'])
        write_json(plugin / '.mcp.json', {'mcpServers': {
            f'grok_{role}': {
                'url': mcp_url(role, port),
                'enabled_tools': ['call_tool'],
                'http_headers_helper': headers_helper,
            } for role in ROLES
        }})
        skill = Path('skills/grok-team')
        (plugin / skill).mkdir(parents=True)
        shutil.copyfile(ROOT / skill / 'SKILL.md', plugin / skill / 'SKILL.md')
        destination.mkdir(mode=0o700)
        try:
            marketplace.replace(destination)
        except OSError:
            destination.rmdir()
            raise


def private_write(path, content, replace=False):
    if path.exists() and not replace:
        return
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        handle.write(content)
        temp = Path(handle.name)
        handle.flush()
        os.fsync(handle.fileno())
    try:
        if replace:
            os.replace(temp, path)
        else:
            os.link(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def update_config(path, token=None, port=None, enable=None):
    original = path.read_bytes() if path.exists() else b''
    data = original.decode('utf8')
    if data.count(START) != data.count(END) or data.count(START) > 1 or (START in data and data.index(END) < data.index(START)):
        raise ValueError('Invalid managed config markers; left config unchanged.')
    before = re.sub(r'(?ms)^' + re.escape(START) + r'\n.*?^' + re.escape(END) + r'\n?', '', data)
    settings = tomllib.loads(before)
    updated = before
    if enable is not None:
        if any(f'grok_{role}' in settings.get('mcp_servers', {}) for role in ROLES):
            raise ValueError('A Grok MCP name already exists outside the managed block.')
        block = [START]
        for role in ROLES:
            block.extend([
                f'[mcp_servers.grok_{role}]',
                f'url = "{mcp_url(role, port)}"',
                f'enabled = {str(enable).lower()}',
                'enabled_tools = ["call_tool"]',
                f'http_headers = {{ Authorization = "Bearer {token}" }}',
                '',
            ])
        block.append(END)
        updated = before.rstrip() + '\n\n' + '\n'.join(block) + '\n'
        parsed = tomllib.loads(updated)
        for role in ROLES:
            parsed['mcp_servers'].pop(f'grok_{role}')
        if not parsed['mcp_servers'] and 'mcp_servers' not in settings:
            parsed.pop('mcp_servers')
        if parsed != settings:
            raise ValueError('Unexpected TOML change; left config unchanged.')
    if original != updated.encode():
        if path.exists() and path.read_bytes() != original:
            raise ValueError('Codex config changed during setup. Retry.')
        private_write(path, updated.encode(), replace=True)


def prepare_marketplace(port):
    if port != MARKETPLACE_PORT:
        raise ValueError(f'The Git marketplace uses port {MARKETPLACE_PORT}. For a custom port use --package or --enable.')
    directory = Path.home() / '.codex/grok-team'
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = directory.stat()
    if directory.is_symlink() or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise ValueError('The Marketplace helper directory must be private and local.')
    command = shlex.join([sys.executable, '-I', str(Path(__file__).resolve()), '--mcp-headers'])
    private_write(directory / 'mcp-headers', f'exec {command}\n'.encode(), replace=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--enable', action='store_true', help='Enable the registrations after checking the local MCP service.')
    action.add_argument('--marketplace', action='store_true', help='Prepare the backend and credential helper for the Git marketplace.')
    action.add_argument('--detach-direct', action='store_true', help='Remove the direct registrations and skill link created by this installer.')
    action.add_argument('--package', type=Path, metavar='DIRECTORY', help='Build an installable local Codex marketplace without changing Codex settings.')
    action.add_argument('--mcp-headers', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--codex-dir', type=Path, default=Path.home() / '.codex')
    args = parser.parse_args()
    config_path = ROOT / 'config.local.json'
    codex = args.codex_dir.expanduser().resolve()
    config_toml = codex / 'config.toml'
    destination = codex / 'skills/grok-team'
    source = ROOT / 'skills/grok-team'
    if args.detach_direct:
        if config_toml.is_symlink():
            raise ValueError('Use an ordinary Codex config file for a verified update.')
        update_config(config_toml)
        if destination.is_symlink() and destination.resolve() == source.resolve():
            destination.unlink()
        print('Direct Grok registrations removed.')
        return
    if args.package or args.mcp_headers:
        config = json.loads(private_text(config_path))
        if args.mcp_headers:
            print(json.dumps({'Authorization': 'Bearer ' + mcp_token(Path(config['mcpTokenFile']))}))
        else:
            package_plugin(args.package, mcp_port(config))
            print(f'Local Grok marketplace created at {args.package.resolve()}')
        return

    state = ROOT / '.state'
    state.mkdir(mode=0o700, exist_ok=True)
    if state.is_symlink() or state.stat().st_mode & 0o077:
        raise ValueError('The SDK state directory must be private and local.')
    token_path = state / 'mcp-token'
    private_write(token_path, (secrets.token_hex(32) + '\n').encode())
    sample = json.loads((ROOT / 'config.example.json').read_text())
    sample.update(
        roots=[str(Path.home() / 'projects'), str(codex / 'worktrees')],
        mcpTokenFile=str(token_path),
        cursorCredentialsFile=str(state / 'sdk-login/credentials.json'),
    )
    private_write(config_path, (json.dumps(sample, indent=2) + '\n').encode())
    config = json.loads(private_text(config_path))
    token = mcp_token(Path(config['mcpTokenFile']))
    if args.enable and config.get('enabled') is not True:
        raise ValueError('SDK configuration has live execution disabled.')
    port = mcp_port(config)
    if args.marketplace:
        prepare_marketplace(port)
        print('Local Grok backend and Marketplace credential helper prepared.')
        return
    if args.enable:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for role in ROLES:
            request = urllib.request.Request(
                mcp_url(role, port),
                data=b'{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}',
                headers={
                    'Authorization': f'Bearer {token}',
                    'Content-Type': 'application/json',
                    'Accept': 'application/json, text/event-stream',
                },
            )
            with opener.open(request, timeout=5) as response:
                tools = json.load(response).get('result', {}).get('tools', [])
                if not any(tool.get('name') == 'call_tool' and 'team' in tool.get('description', '') for tool in tools):
                    raise ValueError(f'Local Grok MCP profile {role} did not advertise the team tool.')
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() or destination.is_symlink():
        if destination.resolve() != source.resolve():
            raise ValueError('An existing Grok skill would be overwritten.')
    else:
        destination.symlink_to(source, target_is_directory=True)
    if config_toml.is_symlink():
        raise ValueError('Use an ordinary Codex config file for a verified update.')
    if config_toml.exists() and not (state / 'codex-config.before.toml').exists():
        private_write(state / 'codex-config.before.toml', config_toml.read_bytes())
    update_config(config_toml, token, port, args.enable)
    print('Codex App skill and three Grok MCP profiles registered (' + ('enabled' if args.enable else 'inactive') + ').')


if __name__ == '__main__':
    main()
