import { channel, findOutcome } from './team.mjs';

export async function inspectSdkSession(sdkRequest, role, { sessionId, continuationToken, request, includeOutcomeWhileRunning }) {
  const list = await sdkRequest(role, 'sessions');
  if (!list.ok) throw new Error('The SDK session list is unavailable.');
  const { sessions } = await list.json();
  const session = sessions.find(item => sessionId
    ? item.sessionId === sessionId
    : item.continuationToken === `${channel}:${continuationToken}`);
  if (!session) return undefined;
  if (typeof session.running !== 'boolean') throw new Error('The SDK session is missing its activity state.');
  if (session.running && !includeOutcomeWhileRunning) return { sessionId: session.sessionId, running: true };
  const response = await sdkRequest(role, `session/${encodeURIComponent(session.sessionId)}/events?format=json`);
  if (!response.ok) throw new Error('The SDK session events are unavailable.');
  const { events } = await response.json();
  return { sessionId: session.sessionId, running: session.running, outcome: findOutcome(events, request) };
}
