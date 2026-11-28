import { defineAgent } from '@grok/agent-sdk';
import { roleConfig } from '../../../lib/team.mjs';

export default defineAgent(roleConfig('advisor'));
