import { Cursor } from '@cursor/sdk';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkModelCatalog, readCursorApiKey } from '../lib/model-check.mjs';

const usage = 'Usage: npm run check:models -- [--list]\nUse --list to show Grok model IDs available to the configured Cursor account.';

async function main() {
  let options;
  try {
    options = parseArgs({
      options: { list: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    }).values;
  } catch {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log(usage);
    return;
  }

  const apiKey = readCursorApiKey(fileURLToPath(new URL('../config.local.json', import.meta.url)));
  const safe = text => text.replaceAll(apiKey, '[redacted]');
  let models;
  if (!options.list) {
    try {
      const { roles, roleConfig } = await import('../lib/roles.mjs');
      models = Object.fromEntries(roles.map(role => [role, roleConfig(role).model]));
    } catch (error) {
      throw new Error(safe(error.message));
    }
  }
  let catalog;
  try {
    catalog = await Cursor.models.list({ apiKey });
  } catch {
    throw new Error('Could not fetch the Cursor model catalog. Check the configured credential and network route.');
  }

  if (options.list) {
    const ids = [...new Set(catalog.map(({ id }) => id).filter(id => /(?:^|[/:])grok(?:[-_.:]|$)/i.test(id)))].sort();
    console.log(ids.length ? safe(ids.join('\n')) : 'The Cursor catalog for this account contains no Grok model IDs.');
    return;
  }

  for (const { role, modelId, problems } of checkModelCatalog(catalog, models)) {
    if (problems.length === 0) {
      console.log(safe(`${role}: ${modelId} is available with the configured parameters.`));
      continue;
    }
    for (const problem of problems) console.error(safe(`${role}: ${modelId}: ${problem}`));
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
