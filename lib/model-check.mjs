import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

function parameterProblems(entry, selected) {
  const declared = new Map((entry.parameters ?? []).map(({ id, values }) => [
    id, new Set(values.map(({ value }) => value)),
  ]));
  const presets = (entry.variants ?? []).map(({ params }) => new Map(params.map(({ id, value }) => [id, value])));
  const declaredValue = ({ id, value }) => declared.get(id)?.has(value);
  if (selected.every(declaredValue) || presets.some(preset => selected.every(param =>
    preset.has(param.id) ? preset.get(param.id) === param.value : declaredValue(param)))) {
    return [];
  }

  const problems = [];
  for (const { id, value } of selected) {
    const values = new Set(declared.get(id));
    for (const preset of presets) {
      if (preset.has(id)) values.add(preset.get(id));
    }
    if (!values.has(value)) {
      const supported = values.size ? `supported values: ${[...values].sort().join(', ')}` : 'parameter is not in the catalog';
      problems.push(`${id}=${value} is unsupported (${supported}).`);
    }
  }
  return problems.length ? problems : ['The parameter combination is not available in the catalog presets.'];
}

export function checkModelCatalog(catalog, models) {
  if (!Array.isArray(catalog)) throw new Error('Cursor returned an invalid model catalog.');
  return Object.entries(models).map(([role, { id, params = [] }]) => {
    const entries = catalog.filter(entry => entry.id === id || entry.aliases?.includes(id));
    const problems = entries.length
      ? entries.map(entry => parameterProblems(entry, params)).sort((a, b) => a.length - b.length)[0]
      : ['Model is not available in this Cursor account catalog.'];
    return { role, modelId: id, problems };
  });
}

function readPrivateJson(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${label} must use an absolute path.`);
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    throw new Error(`Could not open ${label}.`);
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
      throw new Error(`${label} must be a private regular file owned by the current user, with no group or other access.`);
    }
    try {
      return JSON.parse(readFileSync(fd, 'utf8'));
    } catch {
      throw new Error(`Could not read ${label} as JSON.`);
    }
  } finally {
    closeSync(fd);
  }
}

export function readCursorApiKey(configPath) {
  const config = readPrivateJson(configPath, 'config.local.json');
  const credentials = readPrivateJson(config?.cursorCredentialsFile, 'Cursor credential file');
  const apiKey = credentials?.apiKey;
  if (typeof apiKey !== 'string' || !apiKey.startsWith('crsr_')) {
    throw new Error('Cursor credential file must contain a personal Cursor SDK API key.');
  }
  return apiKey;
}
