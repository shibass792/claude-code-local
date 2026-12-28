"use strict";

/** Shared HTTP helper for the platform APIs: JSON in, JSON out, with backoff. */

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

class ApiError extends Error {
  constructor(message, { status = 0, data = null, url = null, retryable = false } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
    this.url = url;
    this.retryable = retryable;
  }
}

const SECRET_QUERY = /token|secret|password|authorization|credential/i;

function redactUrl(url) {
  try {
    const parsed = new URL(String(url));
    for (const key of [...parsed.searchParams.keys()]) {
      if (SECRET_QUERY.test(key)) parsed.searchParams.set(key, "REDACTED");
    }
    return parsed.toString();
  } catch {
    return String(url).replace(
      /([?&][^=]*(?:token|secret|password|authorization|credential)[^=]*=)[^&]*/gi,
      "$1REDACTED"
    );
  }
}

function describe(data, status) {
  if (data && typeof data === "object") {
    const graph = data.error;
    if (graph) {
      const parts = [graph.message, graph.error_user_msg, graph.type, graph.code]
        .filter(Boolean)
        .join(" | ");
      if (parts) return parts;
    }
    if (data.error_description) return String(data.error_description);
    // TikTok wraps failures in { error: { code, message } } or { message }.
    if (data.message) return String(data.message);
  }
  return `HTTP ${status}`;
}

async function requestJson(
  fetchImpl,
  url,
  {
    method = "GET",
    headers = {},
    body = null,
    form = null,
    timeoutMs = 60000,
    retries = 3,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    logger = null,
  } = {}
) {
  if (!fetchImpl) throw new ApiError("No HTTP implementation available", { url });

  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const requestHeaders = { ...headers };
      let payload;
      if (form) {
        requestHeaders["content-type"] = "application/x-www-form-urlencoded";
        payload = new URLSearchParams(form).toString();
      } else if (body !== null) {
        requestHeaders["content-type"] = requestHeaders["content-type"] || "application/json";
        payload = typeof body === "string" ? body : JSON.stringify(body);
      }

      const response = await fetchImpl(url, {
        method,
        headers: requestHeaders,
        body: payload,
        signal: controller.signal,
      });

      const text = await response.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { raw: text.slice(0, 2000) };
        }
      }

      if (response.ok) return { status: response.status, data };

      const retryable = RETRYABLE_STATUS.has(response.status);
      lastError = new ApiError(describe(data, response.status), {
        status: response.status,
        data,
        url,
        retryable,
      });
      if (!retryable || attempt === retries) throw lastError;
    } catch (err) {
      if (err instanceof ApiError && !err.retryable) throw err;
      lastError = err instanceof ApiError ? err : new ApiError(err.message, { url, retryable: true });
      if (attempt === retries) throw lastError;
    } finally {
      clearTimeout(timer);
    }

    const backoff = 1000 * 2 ** attempt;
    if (logger) logger.warn(`${method} ${redactUrl(url)} failed (${lastError.message}); retrying in ${backoff}ms`);
    await sleep(backoff);
  }

  throw lastError;
}

module.exports = { requestJson, ApiError, RETRYABLE_STATUS, redactUrl };
