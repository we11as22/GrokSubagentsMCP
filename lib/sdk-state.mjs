import { channel, findOutcome, findProgress } from './team.mjs';

async function sessionEvents(sdkRequest, profile, sessionId) {
  const response = await sdkRequest(profile, `session/${encodeURIComponent(sessionId)}/events?format=json`);
  if (!response.ok) throw new Error('The SDK session events are unavailable.');
  const { events } = await response.json();
  return events;
}

export async function readSdkProgress(sdkRequest, profile, sessionId, request) {
  return findProgress(await sessionEvents(sdkRequest, profile, sessionId), request);
}

export async function readSdkCost(sdkRequest, profile, sessionId) {
  const response = await sdkRequest(profile, `session/${encodeURIComponent(sessionId)}/cost`);
  if (!response.ok) throw new Error('The SDK session cost is unavailable.');
  return response.json();
}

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
  const events = await sessionEvents(sdkRequest, role, session.sessionId);
  return { sessionId: session.sessionId, running: session.running, outcome: findOutcome(events, request) };
}
