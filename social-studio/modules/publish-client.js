'use strict';

/**
 * Desktop → publish-server client.
 * Only called AFTER local human approval.
 */

const http = require('http');
const https = require('https');
const { URL } = require('url');

function postJson(urlString, body, headers = {}, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch (err) {
      reject(err);
      return;
    }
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
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { raw: data };
          }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('publish-server timeout'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function getJson(urlString, timeoutMs = 1200) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      resolve({ online: false, body: null });
      return;
    }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        timeout: timeoutMs,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            resolve({ online: res.statusCode === 200, body: JSON.parse(data || '{}'), status: res.statusCode });
          } catch {
            resolve({ online: res.statusCode === 200, body: null, status: res.statusCode });
          }
        });
      }
    );
    req.on('error', () => resolve({ online: false, body: null }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ online: false, body: null });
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
  const token = cfg.sharedToken || '';
  const live = Boolean(cfg.preferLive || cfg.live);
  const timeoutMs = live ? cfg.liveTimeoutMs || 120000 : cfg.timeoutMs || 8000;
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

  try {
    const res = await postJson(
      `${baseUrl}/v1/publish`,
      payload,
      {
        Authorization: `Bearer ${token}`,
      },
      timeoutMs
    );
    return {
      forwarded: res.status >= 200 && res.status < 300 && res.body?.ok !== false,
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
  probePublishServer,
  forwardApprovedCampaign,
  postJson,
  getJson,
};
