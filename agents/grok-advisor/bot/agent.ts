import { defineAgent } from '@grok/agent-sdk';
import { roleConfig } from '../../../lib/roles.mjs';

export default defineAgent(roleConfig('advisor'));
