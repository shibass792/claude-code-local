'use strict';

/**
 * Desktop → publish-server client.
 * Only called AFTER local human approval.
 */

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

/** Overall HTTP deadline for live /v1/publish (IG/FB/TT polls can take minutes). */
const DEFAULT_LIVE_TIMEOUT_MS = 900000;

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function collectUtf8Body(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    res.on('error', reject);
  });
}

function postJson(urlString, body, headers = {}, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let deadline = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      fn(value);
    };

    const lib = url.protocol === 'https:' ? https : http;
    const payload = JSON.stringify(body);
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
        timeout: timeoutMs,
      },
      async (res) => {
        try {
          const data = await collectUtf8Body(res);
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { raw: data };
          }
          finish(resolve, { status: res.statusCode || 0, body: parsed });
        } catch (err) {
          finish(reject, err);
        }
      }
    );

    deadline = setTimeout(() => {
      req.destroy();
      finish(reject, new Error('publish-server overall deadline'));
    }, timeoutMs);

    req.on('timeout', () => {
      req.destroy();
      finish(reject, new Error('publish-server idle timeout'));
    });
    req.on('error', (err) => finish(reject, err));
    req.write(payload);
    req.end();
  });
}

function getJson(urlString, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const offline = (status) => resolve({ online: false, body: null, status });
    let url;
    try {
      url = new URL(urlString);
    } catch {
      offline();
      return;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      offline();
      return;
    }

    let settled = false;
    let deadline = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      resolve(value);
    };

    const lib = url.protocol === 'https:' ? https : http;
    let req;
    try {
      req = lib.get(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          timeout: timeoutMs,
        },
        async (res) => {
          try {
            const data = await collectUtf8Body(res);
            try {
              finish({
                online: res.statusCode === 200,
                body: JSON.parse(data || '{}'),
                status: res.statusCode,
              });
            } catch {
              finish({ online: res.statusCode === 200, body: null, status: res.statusCode });
            }
          } catch {
            finish({ online: false, body: null });
          }
        }
      );
    } catch {
      offline();
      return;
    }

    deadline = setTimeout(() => {
      req.destroy();
      finish({ online: false, body: null });
    }, timeoutMs);
    req.on('error', () => finish({ online: false, body: null }));
    req.on('timeout', () => {
      req.destroy();
      finish({ online: false, body: null });
    });
  });
}

async function probePublishServer(cfg = {}) {
  const baseUrl = (cfg.baseUrl || 'http://127.0.0.1:8787').replace(/\/$/, '');
  const result = await getJson(`${baseUrl}/v1/health`);
  return {
    online: Boolean(result.online),
    baseUrl,
    health: result.body,
  };
}

async function forwardApprovedCampaign(campaign, platforms, cfg = {}) {
  if (!cfg.enabled) {
    return { forwarded: false, reason: 'publishServer.enabled=false' };
  }
  const baseUrl = (cfg.baseUrl || 'http://127.0.0.1:8787').replace(/\/$/, '');
  let parsedBase;
  try {
    parsedBase = new URL(baseUrl);
  } catch (err) {
    return { forwarded: false, error: `baseUrl לא תקין: ${err.message}` };
  }
  if (parsedBase.protocol === 'http:' && !isLoopbackHost(parsedBase.hostname)) {
    return {
      forwarded: false,
      error: 'publishServer.baseUrl חייב להיות HTTPS מחוץ ל-localhost (טוקן לא יישלח ב-HTTP רגיל)',
    };
  }

  const token = cfg.sharedToken || '';
  const live = Boolean(cfg.preferLive || cfg.live);
  // Live Graph/TikTok polls can take several minutes per platform; 120s aborted the
  // client while the server kept posting → false FAILED + retry double-posts.
  const timeoutMs = live ? cfg.liveTimeoutMs || DEFAULT_LIVE_TIMEOUT_MS : cfg.timeoutMs || 8000;
  const payload = {
    campaign: {
      id: campaign.id,
      title: campaign.title,
      captionHe: campaign.captionHe,
      captionEn: campaign.captionEn,
      hashtags: campaign.hashtags,
      videoPath: campaign.videoPath || '',
      style: campaign.style,
      status: campaign.status,
    },
    platforms,
    approvedAt: new Date().toISOString(),
    videoPath: campaign.videoPath || '',
    publicMediaUrl: campaign.publicMediaUrl || cfg.publicMediaUrl || '',
    mediaBaseUrl: cfg.mediaBaseUrl || '',
  };

  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await postJson(`${baseUrl}/v1/publish`, payload, headers, timeoutMs);
    return {
      forwarded: res.status >= 200 && res.status < 300 && res.body?.ok === true,
      status: res.status,
      body: res.body,
      liveAttempted: live || res.body?.dryRun === false,
    };
  } catch (err) {
    return {
      forwarded: false,
      error: err.message || String(err),
      liveAttempted: live,
    };
  }
}

module.exports = {
  DEFAULT_LIVE_TIMEOUT_MS,
  probePublishServer,
  forwardApprovedCampaign,
  postJson,
  getJson,
  isLoopbackHost,
};
