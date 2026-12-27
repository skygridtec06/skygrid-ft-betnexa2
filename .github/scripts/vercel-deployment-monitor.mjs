import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const VERCEL_API_BASE = 'https://api.vercel.com';
const GITHUB_API_BASE = process.env.GITHUB_API_URL || 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';

const PAUSE_SIGNAL = /\b(?:billing|payment required|payment past due|past due|suspend(?:ed|sion)?|paused|pause|usage limit|plan limit|account disabled)\b/i;
const PAUSE_RESPONSE_SIGNAL = /\b(?:payment required|billing (?:issue|suspended|suspension|paused|past due)|(?:deployment|project|team|account) (?:is )?(?:paused|suspended)|paused (?:due to|for) (?:billing|payment)|account suspended)\b/i;

function isExplicitPause(status, payload) {
  if (status === 402) return true;

  if (payload && typeof payload === 'object') {
    if (payload.paused === true || payload.isPaused === true) return true;
    if (['paused', 'suspended'].includes(String(payload.status || '').toLowerCase())) return true;

    const error = payload.error && typeof payload.error === 'object' ? payload.error : {};
    const usageStatus = payload.usageStatus && typeof payload.usageStatus === 'object'
      ? payload.usageStatus
      : {};
    const latestDeployments = Array.isArray(payload.latestDeployments) ? payload.latestDeployments : [];
    const signals = [
      error.code,
      error.message,
      payload.message,
      payload.reason,
      payload.billingStatus,
      usageStatus.status,
      usageStatus.message,
      ...latestDeployments.flatMap((deployment) => [
        deployment.readySubstate,
        deployment.error?.code,
        deployment.error?.message,
      ]),
    ].filter((value) => typeof value === 'string').join(' ');

    if ((status === 403 || status >= 400) && PAUSE_SIGNAL.test(signals)) return true;
  }

  return false;
}

function shouldSendPauseAlert(isPaused, previousState) {
  return isPaused && previousState !== 'paused';
}

function isExplicitPauseResponse(status, body) {
  return status === 402 || PAUSE_RESPONSE_SIGNAL.test(String(body || ''));
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { message: text.slice(0, 4000) };
  }
  return { status: response.status, payload };
}

async function inspectVercel() {
  const token = process.env.VERCEL_API_TOKEN;
  const teamId = process.env.VERCEL_TEAM_ID;
  const projectIds = [
    process.env.VERCEL_FRONTEND_PROJECT_ID,
    process.env.VERCEL_BACKEND_PROJECT_ID,
  ].filter(Boolean);

  if (!token || !teamId || projectIds.length !== 2) {
    throw new Error('Vercel monitor configuration is incomplete.');
  }

  let paused = false;
  for (const projectId of projectIds) {
    const url = new URL(`${VERCEL_API_BASE}/v9/projects/${encodeURIComponent(projectId)}`);
    url.searchParams.set('teamId', teamId);
    const result = await fetchJson(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (isExplicitPause(result.status, result.payload)) {
      paused = true;
    } else if (result.status < 200 || result.status >= 300) {
      throw new Error(`Vercel project status check failed (HTTP ${result.status}).`);
    }
  }

  const productionUrls = [
    'https://betnexa.co.ke',
    'https://www.betnexabackend.co.ke/api/health',
  ];
  for (const productionUrl of productionUrls) {
    let response;
    try {
      response = await fetch(productionUrl, {
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new Error(`Production availability check failed: ${error.message}`);
    }

    const body = (await response.text()).slice(0, 4000);
    if (isExplicitPauseResponse(response.status, body)) {
      paused = true;
    }
  }

  return paused;
}

async function githubRequest(path, method = 'GET', body) {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!token || !repository) throw new Error('GitHub Actions state configuration is incomplete.');

  const response = await fetch(`${GITHUB_API_BASE}/repos/${repository}${path}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });

  if (response.status === 404 && method === 'GET') return null;
  if (response.status === 204) return {};

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub alert state update failed (HTTP ${response.status}).`);
  }
  return responseText ? JSON.parse(responseText) : {};
}

async function readPreviousState() {
  const variable = await githubRequest('/actions/variables/VERCEL_PAUSE_ALERT_STATE');
  return variable?.value || null;
}

async function writeState(value) {
  const path = '/actions/variables/VERCEL_PAUSE_ALERT_STATE';
  const existing = await githubRequest(path);
  if (existing) {
    await githubRequest(path, 'PATCH', { name: 'VERCEL_PAUSE_ALERT_STATE', value });
  } else {
    await githubRequest('/actions/variables', 'POST', {
      name: 'VERCEL_PAUSE_ALERT_STATE',
      value,
    });
  }
}

async function sendPauseSms() {
  const { TEXTSMS_API_KEY, TEXTSMS_PARTNER_ID, TEXTSMS_SHORTCODE, ADMIN_SMS_PHONE } = process.env;
  if (!TEXTSMS_API_KEY || !TEXTSMS_PARTNER_ID || !TEXTSMS_SHORTCODE || !ADMIN_SMS_PHONE) {
    throw new Error('TextSMS or recipient secrets are missing.');
  }

  const mobile = ADMIN_SMS_PHONE.replace(/\D/g, '');
  const normalizedMobile = mobile.startsWith('0') && mobile.length === 10
    ? `254${mobile.slice(1)}`
    : mobile.startsWith('254') && mobile.length === 12
    ? mobile
    : (mobile.startsWith('7') || mobile.startsWith('1')) && mobile.length === 9
    ? `254${mobile}`
    : mobile;
  const response = await fetch('https://sms.textsms.co.ke/api/services/sendsms/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apikey: TEXTSMS_API_KEY,
      partnerID: String(TEXTSMS_PARTNER_ID),
      shortcode: TEXTSMS_SHORTCODE,
      mobile: normalizedMobile,
      message: 'BETNEXA ALERT: Vercel reports a billing or deployment pause affecting a production project. Please check your Vercel billing and deployment status.',
    }),
    signal: AbortSignal.timeout(15_000),
  });

  const payload = await response.json().catch(() => null);
  const result = Array.isArray(payload?.responses) ? payload.responses[0] : payload;
  const code = String(
    result?.['response-code']
      ?? result?.['respose-code']
      ?? result?.response_code
      ?? result?.status
      ?? '',
  ).trim();
  const sent = response.ok && (
    ['200', '0'].includes(code)
    || result?.status === 'success'
    || result?.success === true
    || payload?.status === 'success'
    || payload?.success === true
  );

  if (!sent) throw new Error('TextSMS did not confirm delivery of the pause alert.');
}

async function main() {
  const paused = await inspectVercel();
  const previousState = await readPreviousState();

  if (shouldSendPauseAlert(paused, previousState)) {
    await sendPauseSms();
    console.log('Pause detected; SMS sent.');
  }

  const nextState = paused ? 'paused' : 'active';
  if (nextState !== previousState) {
    await writeState(nextState);
  }
  console.log(`Vercel production pause state: ${nextState}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message || 'Vercel pause monitor failed.');
    process.exitCode = 1;
  });
}

export { isExplicitPause, isExplicitPauseResponse, shouldSendPauseAlert };