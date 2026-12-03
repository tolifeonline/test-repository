
const reply = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers
    }
  });

const SESSION_COOKIE = "showcase_session";
const SESSION_SECONDS = 8 * 60 * 60;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;

const CONFIG_VERSION = "1.0";
const CONFIG_MAX_BYTES = 256 * 1024;
const CONFIG_MAX_CHAPTERS = 30;
const CONFIG_MAX_ACTIONS_PER_CHAPTER = 50;
const CONFIG_MAX_DEPTH = 20;

const CONFIG_ALLOWED_HOSTS = new Set([
  "astronomicaltime.com",
  "www.astronomicaltime.com"
]);

const CONFIG_ALLOWED_ACTIONS = new Set([
  "navigate",
  "waitForElement",
  "scrollIntoView",
  "click",
  "selectOption",
  "wait",
  "scrollTo",
  "resetScroll"
]);

const CONFIG_DANGEROUS_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype"
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded =
    normalized + "=".repeat((4 - normalized.length % 4) % 4);

  const binary = atob(padded);

  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function getSigningKey(secret) {
  if (!secret) {
    throw new Error("AUTH_SIGNING_SECRET is not configured.");
  }

  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign", "verify"]
  );
}

async function createToken(role, secret) {
  const now = Math.floor(Date.now() / 1000);

  const payload = base64UrlEncode(
    encoder.encode(JSON.stringify({
      role,
      iat: now,
      exp: now + SESSION_SECONDS
    }))
  );

  const key = await getSigningKey(secret);

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload)
  );

  return `${payload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

async function verifyToken(token, secret) {
  if (!token || !secret) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  try {
    const key = await getSigningKey(secret);

    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(parts[1]),
      encoder.encode(parts[0])
    );

    if (!valid) return null;

    const claims = JSON.parse(
      decoder.decode(base64UrlDecode(parts[0]))
    );

    if (!["admin", "viewer"].includes(claims.role)) {
      return null;
    }

    if (
      !Number.isFinite(claims.exp) ||
      claims.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }

    return claims;
  } catch {
    return null;
  }
}

function getCookie(request, name) {
  const cookies = request.headers.get("cookie") || "";

  for (const item of cookies.split(";")) {
    const index = item.indexOf("=");

    if (index < 0) continue;

    const key = item.slice(0, index).trim();

    if (key === name) {
      return item.slice(index + 1).trim();
    }
  }

  return null;
}

function createSessionCookie(token) {
  return [
    `${SESSION_COOKIE}=${token}`,
    "Path=/api",
    `Max-Age=${SESSION_SECONDS}`,
    "HttpOnly",
    "Secure",
    "SameSite=Strict"
  ].join("; ");
}

function clearSessionCookie() {
  return [
    `${SESSION_COOKIE}=`,
    "Path=/api",
    "Max-Age=0",
    "HttpOnly",
    "Secure",
    "SameSite=Strict"
  ].join("; ");
}

function isSameOrigin(request) {
  const origin = request.headers.get("origin");

  if (!origin) return false;

  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function constantTimeEqual(left, right) {
  const a = encoder.encode(String(left ?? ""));
  const b = encoder.encode(String(right ?? ""));

  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);

  for (let i = 0; i < length; i++) {
    difference |= (a[i] || 0) ^ (b[i] || 0);
  }

  return difference === 0;
}

async function readJson(request) {
  try {
    const value = await request.json();

    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }

    return value;
  } catch {
    return null;
  }
}


function parseConfigJson(source) {
  if (typeof source !== "string") {
    throw new Error("Configuration must be JSON text.");
  }

  if (new TextEncoder().encode(source).byteLength > CONFIG_MAX_BYTES) {
    throw new Error("Configuration exceeds the 256 KB limit.");
  }

  let index = 0;

  function whitespace() {
    while (/\s/.test(source[index] || "") && index < source.length) {
      index++;
    }
  }

  function parseString() {
    const start = index;

    if (source[index] !== '"') {
      throw new Error("Expected a JSON string.");
    }

    index++;

    while (index < source.length) {
      const char = source[index++];

      if (char === "\\") {
        if (index >= source.length) {
          throw new Error("Invalid JSON escape.");
        }

        index++;
        continue;
      }

      if (char === '"') {
        return JSON.parse(source.slice(start, index));
      }

      if (char.charCodeAt(0) < 0x20) {
        throw new Error("Invalid control character in JSON string.");
      }
    }

    throw new Error("Unterminated JSON string.");
  }

  function parseValue(depth = 0) {
    if (depth > CONFIG_MAX_DEPTH) {
      throw new Error("Configuration nesting is too deep.");
    }

    whitespace();

    const char = source[index];

    if (char === "{") {
      index++;

      const result = Object.create(null);
      const keys = new Set();

      whitespace();

      if (source[index] === "}") {
        index++;
        return result;
      }

      while (index < source.length) {
        whitespace();

        const key = parseString();

        if (keys.has(key)) {
          throw new Error(`Duplicate JSON property: ${key}`);
        }

        if (CONFIG_DANGEROUS_KEYS.has(key)) {
          throw new Error(`Forbidden JSON property: ${key}`);
        }

        keys.add(key);

        whitespace();

        if (source[index++] !== ":") {
          throw new Error("Expected ':' after JSON property.");
        }

        result[key] = parseValue(depth + 1);

        whitespace();

        const separator = source[index++];

        if (separator === "}") return result;
        if (separator !== ",") {
          throw new Error("Expected ',' or '}' in JSON object.");
        }
      }

      throw new Error("Unterminated JSON object.");
    }

    if (char === "[") {
      index++;

      const result = [];

      whitespace();

      if (source[index] === "]") {
        index++;
        return result;
      }

      while (index < source.length) {
        result.push(parseValue(depth + 1));

        whitespace();

        const separator = source[index++];

        if (separator === "]") return result;
        if (separator !== ",") {
          throw new Error("Expected ',' or ']' in JSON array.");
        }
      }

      throw new Error("Unterminated JSON array.");
    }

    if (char === '"') {
      return parseString();
    }

    const remaining = source.slice(index);

    for (const [literal, value] of [
      ["true", true],
      ["false", false],
      ["null", null]
    ]) {
      if (remaining.startsWith(literal)) {
        index += literal.length;
        return value;
      }
    }

    const number = remaining.match(
      /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/
    );

    if (number) {
      index += number[0].length;

      const value = Number(number[0]);

      if (!Number.isFinite(value)) {
        throw new Error("Invalid JSON number.");
      }

      return value;
    }

    throw new Error("Invalid JSON value.");
  }

  const result = parseValue();

  whitespace();

  if (index !== source.length) {
    throw new Error("Unexpected content after JSON configuration.");
  }

  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result)
  ) {
    throw new Error("Configuration must be a JSON object.");
  }

  return result;
}


function validatePresentationConfig(config) {
  const errors = [];

  const addError = (path, message) => {
    errors.push({ path, message });
  };

  const isObject = value =>
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value);

  const validText = (value, maxLength) =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength;

  const validWebsiteUrl = value => {
    try {
      const url = new URL(value);

      return (
        url.protocol === "https:" &&
        CONFIG_ALLOWED_HOSTS.has(url.hostname.toLowerCase()) &&
        (!url.port || url.port === "443") &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  };

  if (config.schemaVersion !== CONFIG_VERSION) {
    addError(
      "$.schemaVersion",
      `Expected schema version ${CONFIG_VERSION}.`
    );
  }

  if (config.presentationId !== "presentation-1") {
    addError(
      "$.presentationId",
      "Only presentation-1 is supported by this configuration."
    );
  }

  if (!validText(config.title, 120)) {
    addError("$.title", "Title must contain 1–120 characters.");
  }

  if (!isObject(config.website)) {
    addError("$.website", "Website settings are required.");
  } else {
    if (!validWebsiteUrl(config.website.baseUrl)) {
      addError(
        "$.website.baseUrl",
        "Website URL must use HTTPS and an authorised hostname."
      );
    }

    if (
      !Array.isArray(config.website.allowedHosts) ||
      config.website.allowedHosts.length === 0 ||
      config.website.allowedHosts.some(
        host => !CONFIG_ALLOWED_HOSTS.has(host)
      )
    ) {
      addError(
        "$.website.allowedHosts",
        "Website hosts must use the platform's approved host allowlist."
      );
    }
  }

  if (!isObject(config.settings)) {
    addError("$.settings", "Presentation settings are required.");
  } else {
    if (config.settings.chapterFailurePolicy !== "skip") {
      addError(
        "$.settings.chapterFailurePolicy",
        "Chapter failure policy must be 'skip'."
      );
    }

    if (config.settings.maxConsecutiveSkippedChapters !== 3) {
      addError(
        "$.settings.maxConsecutiveSkippedChapters",
        "The consecutive skipped chapter limit must be 3."
      );
    }

    if (
      !Number.isInteger(config.settings.defaultActionTimeoutMs) ||
      config.settings.defaultActionTimeoutMs < 1000 ||
      config.settings.defaultActionTimeoutMs > 30000
    ) {
      addError(
        "$.settings.defaultActionTimeoutMs",
        "Action timeout must be between 1000 and 30000 milliseconds."
      );
    }

    if (
      !Number.isInteger(config.settings.defaultWaitMs) ||
      config.settings.defaultWaitMs < 0 ||
      config.settings.defaultWaitMs > 10000
    ) {
      addError(
        "$.settings.defaultWaitMs",
        "Default wait must be between 0 and 10000 milliseconds."
      );
    }
  }

  if (
    !Array.isArray(config.chapters) ||
    config.chapters.length === 0 ||
    config.chapters.length > CONFIG_MAX_CHAPTERS
  ) {
    addError(
      "$.chapters",
      `Provide between 1 and ${CONFIG_MAX_CHAPTERS} chapters.`
    );

    return { valid: false, errors };
  }

  const chapterIds = new Set();

  config.chapters.forEach((chapter, chapterIndex) => {
    const path = `$.chapters[${chapterIndex}]`;

    if (!isObject(chapter)) {
      addError(path, "Chapter must be an object.");
      return;
    }

    if (
      !validText(chapter.id, 80) ||
      !/^[a-zA-Z0-9_-]+$/.test(chapter.id)
    ) {
      addError(`${path}.id`, "Invalid chapter ID.");
    } else if (chapterIds.has(chapter.id)) {
      addError(`${path}.id`, "Chapter IDs must be unique.");
    } else {
      chapterIds.add(chapter.id);
    }

    if (!validText(chapter.title, 120)) {
      addError(`${path}.title`, "Chapter title is required.");
    }

    if (
      typeof chapter.description !== "string" ||
      chapter.description.length > 500
    ) {
      addError(
        `${path}.description`,
        "Description must be a string of at most 500 characters."
      );
    }

    if (
      !Number.isInteger(chapter.durationSeconds) ||
      chapter.durationSeconds < 1 ||
      chapter.durationSeconds > 900
    ) {
      addError(
        `${path}.durationSeconds`,
        "Chapter duration must be between 1 and 900 seconds."
      );
    }

    if (!validWebsiteUrl(chapter.url)) {
      addError(
        `${path}.url`,
        "Chapter URL must use HTTPS and an authorised hostname."
      );
    }

    if (
      !Array.isArray(chapter.actions) ||
      chapter.actions.length > CONFIG_MAX_ACTIONS_PER_CHAPTER
    ) {
      addError(
        `${path}.actions`,
        `Provide no more than ${CONFIG_MAX_ACTIONS_PER_CHAPTER} actions.`
      );

      return;
    }

    chapter.actions.forEach((action, actionIndex) => {
      const actionPath = `${path}.actions[${actionIndex}]`;

      if (!isObject(action)) {
        addError(actionPath, "Action must be an object.");
        return;
      }

      if (!CONFIG_ALLOWED_ACTIONS.has(action.type)) {
        addError(
          `${actionPath}.type`,
          "Unsupported browser action."
        );

        return;
      }

      if (
        action.type === "navigate" &&
        !validWebsiteUrl(action.url)
      ) {
        addError(
          `${actionPath}.url`,
          "Navigation URL is not authorised."
        );
      }

      if (
        ["wait", "waitForElement", "scrollIntoView", "click",
         "selectOption"].includes(action.type) &&
        action.selector !== undefined &&
        !validText(action.selector, 300)
      ) {
        addError(
          `${actionPath}.selector`,
          "Selector must be a non-empty string of at most 300 characters."
        );
      }

      if (
        action.frameSelector !== undefined &&
        (
          !["waitForElement", "scrollIntoView", "click",
            "selectOption"].includes(action.type) ||
          !validText(action.frameSelector, 300)
        )
      ) {
        addError(
          `${actionPath}.frameSelector`,
          "Frame selector must be a non-empty string of at most 300 characters and can only be used with element actions."
        );
      }

      if (
        action.type === "wait" &&
        (
          !Number.isInteger(action.milliseconds) ||
          action.milliseconds < 0 ||
          action.milliseconds > 30000
        )
      ) {
        addError(
          `${actionPath}.milliseconds`,
          "Wait must be between 0 and 30000 milliseconds."
        );
      }

      if (
        action.timeoutMs !== undefined &&
        (
          !Number.isInteger(action.timeoutMs) ||
          action.timeoutMs < 1000 ||
          action.timeoutMs > 30000
        )
      ) {
        addError(
          `${actionPath}.timeoutMs`,
          "Action timeout must be between 1000 and 30000 milliseconds."
        );
      }
    });
  });

  return {
    valid: errors.length === 0,
    errors
  };
}



export class ActivePresentation {
  constructor(state, env) {
    this.state = state;
    this.env = env;

    this.sessionId = null;
    this.startedAt = null;
    this.busy = false;

    state.blockConcurrencyWhile(async () => {
      const saved = await state.storage.get("active");

      if (saved) {
        this.sessionId = saved.sessionId;
        this.startedAt = saved.startedAt;
      }
    });
  }

  async authenticate(request) {
    const token = getCookie(request, SESSION_COOKIE);

    return verifyToken(
      token,
      this.env.AUTH_SIGNING_SECRET
    );
  }
  authenticateRunner(request) {
    const authorization = request.headers.get("authorization") || "";
    const match = authorization.match(/^Bearer\s+(.+)$/i);

    if (!match || !this.env.RUNNER_AUTH_TOKEN) {
      return false;
    }

    return constantTimeEqual(
      match[1].trim(),
      this.env.RUNNER_AUTH_TOKEN
    );
  }

  async dispatchWorkflow(sessionId) {
    const token = this.env.GITHUB_ACTIONS_TOKEN;

    if (!token) {
      throw new Error("GITHUB_ACTIONS_TOKEN is not configured.");
    }

    const response = await fetch(
      "https://api.github.com/repos/tolifeonline/Showcase-platform/actions/workflows/browser-session.yml/dispatches",
      {
        method: "POST",
        headers: {
          "authorization": `Bearer ${token}`,
          "accept": "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "Showcase-Platform-Worker"
        },
        body: JSON.stringify({
          ref: "main",
          inputs: {
            session_id: sessionId
          }
        }),
        signal: AbortSignal.timeout(15000)
      }
    );

    if (!response.ok) {
      const details = await response.text();

      throw new Error(
        `GitHub workflow dispatch failed (${response.status}): ${details}`
      );
    }

    return true;
  }

  async loginAttemptsKey(request) {
    const ip =
      request.headers.get("cf-connecting-ip") || "unknown";

    const digest = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(ip)
    );

    return `auth:attempts:${base64UrlEncode(new Uint8Array(digest))}`;
  }


async checkLoginLimit(request) {
  const key = await this.loginAttemptsKey(request);
  const now = Date.now();

  return this.state.storage.transaction(async txn => {
    const previous = (await txn.get(key)) || [];

    const recent = previous.filter(timestamp =>
      Number.isFinite(timestamp) &&
      now - timestamp < LOGIN_WINDOW_MS
    );

    if (recent.length >= LOGIN_MAX_ATTEMPTS) {
      await txn.put(key, recent);
      return false;
    }

    recent.push(now);

    await txn.put(key, recent);

    return true;
  });
}


  async clearLoginLimit(request) {
    const key = await this.loginAttemptsKey(request);

    await this.state.storage.delete(key);
  }

  async login(request, role) {
    if (!isSameOrigin(request)) {
      return reply({ error: "Invalid request origin." }, 403);
    }

    const secretName =
      role === "admin"
        ? "ADMIN_PASSWORD"
        : "PRESENTATION_ACCESS_CODE";

    const expected = this.env[secretName];

    if (!expected || !this.env.AUTH_SIGNING_SECRET) {
      return reply({
        error: "Authentication is not configured correctly."
      }, 503);
    }

    if (!(await this.checkLoginLimit(request))) {
      return reply({
        error: "Too many login attempts. Please try again later."
      }, 429);
    }

    const body = await readJson(request);

    if (
      !body ||
      typeof body.credential !== "string" ||
      !constantTimeEqual(body.credential, expected)
    ) {
      return reply({ error: "Invalid credentials." }, 401);
    }

    await this.clearLoginLimit(request);

    const token = await createToken(
      role,
      this.env.AUTH_SIGNING_SECRET
    );

    return reply(
      { ok: true, role },
      200,
      { "set-cookie": createSessionCookie(token) }
    );
  }
 async getPresentationState() {
    const saved = await this.state.storage.get("presentation");
    const sessionConfig = await this.getSessionConfig();
    const chapters = sessionConfig?.config?.chapters || [];

    const totalChapters = chapters.length;

    if (!saved) {
      return {
        status: "idle",
        chapterIndex: 0,
        chapterCount: totalChapters,
        chapterTitle: chapters[0]?.title || "",
        chapterDescription: chapters[0]?.description || "",
        elapsedSeconds: 0,
        durationSeconds: chapters[0]?.durationSeconds || 0,
        progressPercent: 0,
        consecutiveSkippedChapters: 0
      };
    }

    const chapterIndex = Math.max(
      0,
      Math.min(
        Math.max(0, totalChapters - 1),
        Number.isInteger(saved.chapterIndex) ? saved.chapterIndex : 0
      )
    );

    let elapsedMs = Math.max(0, saved.elapsedMs || 0);

    // The runner controls chapter advancement.
    // This only updates the elapsed time within the current chapter.
    if (saved.status === "playing") {
      elapsedMs += Math.max(0, Date.now() - saved.updatedAt);
    }

    const durationSeconds =
      chapters[chapterIndex]?.durationSeconds || 0;

    const totalDurationSeconds = chapters.reduce(
      (total, chapter) => total + chapter.durationSeconds,
      0
    );

    const completedDurationSeconds = chapters
      .slice(0, chapterIndex)
      .reduce(
        (total, chapter) => total + chapter.durationSeconds,
        0
      );

    const elapsedSeconds = durationSeconds
      ? Math.min(elapsedMs / 1000, durationSeconds)
      : 0;

    const progressPercent = saved.status === "completed"
      ? 100
      : totalDurationSeconds > 0
        ? Math.min(
            100,
            (
              completedDurationSeconds +
              elapsedSeconds
            ) / totalDurationSeconds * 100
          )
        : 0;

    return {
      status: saved.status || "idle",
      chapterIndex,
      chapterCount: totalChapters,
      chapterTitle: chapters[chapterIndex]?.title || "",
      chapterDescription: chapters[chapterIndex]?.description || "",
      elapsedSeconds,
      durationSeconds,
      progressPercent,
      consecutiveSkippedChapters:
        saved.consecutiveSkippedChapters || 0,
      pausedReason: saved.pausedReason || null
    };
  }

async savePresentationState(
  status,
  chapterIndex,
  elapsedMs = 0,
  extra = {}
) {
  const existing = await this.state.storage.get("presentation");

  await this.state.storage.put("presentation", {
    status,
    chapterIndex,
    elapsedMs,
    updatedAt: Date.now(),
    consecutiveSkippedChapters:
      Number.isInteger(extra.consecutiveSkippedChapters)
        ? extra.consecutiveSkippedChapters
        : existing?.consecutiveSkippedChapters || 0,
    pausedReason:
      extra.pausedReason !== undefined
        ? extra.pausedReason
        : existing?.pausedReason || null
  });
}


  async getDraftConfig() {
    return await this.state.storage.get("presentation1:draft") || null;
  }

  async saveDraftConfig(config) {
    const draft = {
      config,
      updatedAt: Date.now()
    };

    await this.state.storage.put("presentation1:draft", draft);

    return draft;
  }

  async getPublishedConfig() {
    return await this.state.storage.get("presentation1:published") || null;
  }

  async publishDraftConfig() {
    const draft = await this.getDraftConfig();

    if (!draft || !draft.config) {
      throw new Error("There is no saved draft to publish.");
    }

    const validation = validatePresentationConfig(draft.config);

    if (!validation.valid) {
      return {
        published: false,
        errors: validation.errors
      };
    }

    const previous = await this.getPublishedConfig();
    const nextVersion = (previous?.version || 0) + 1;

    const published = {
      version: nextVersion,
      publishedAt: Date.now(),
      config: draft.config
    };

    // Store the entire published record as one value.
    // This avoids a partially updated config/version pair.
    await this.state.storage.put(
      "presentation1:published",
      published
    );

    return {
      published: true,
      version: published.version,
      publishedAt: published.publishedAt
    };
  }

  async getSessionConfig() {
    return await this.state.storage.get("session:config") || null;
  }

  async pinPublishedConfigToSession() {
    const published = await this.getPublishedConfig();

    if (!published || !published.config) {
      throw new Error(
        "Presentation 1 has no published configuration. Publish a valid configuration before starting it."
      );
    }

    const snapshot = {
      version: published.version,
      pinnedAt: Date.now(),
      config: published.config
    };

    await this.state.storage.put("session:config", snapshot);

    return snapshot;
  }


  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    // Public health check. Does not expose the session ID.
    if (path === "/api/health" && method === "GET") {
      return reply({
        ok: true,
        active: !!this.sessionId,
        startedAt: this.startedAt
      });
    }

    // Runner requests use separate bearer-token authentication.
    const isRunnerRoute = path.startsWith("/api/runner/");

    if (isRunnerRoute) {
      if (!(await this.authenticateRunner(request))) {
        return reply({ error: "Runner authentication required." }, 401);
      }
    }

    // Protect browser API-changing requests against cross-origin use.
    if (
      path.startsWith("/api/") &&
      !isRunnerRoute &&
      method !== "GET" &&
      !isSameOrigin(request)
    ) {
      return reply({ error: "Invalid request origin." }, 403);
    }
	
	
    // Presentation 1 configuration: administrator-only endpoints.
    if (
      path.startsWith("/api/admin/config/") &&
      ["GET", "PUT", "POST"].includes(method)
    ) {
      const claims = await this.authenticate(request);

      if (claims?.role !== "admin") {
        return reply({
          error: "Administrator access required."
        }, 403);
      }

      // Retrieve the current draft.
      if (
        path === "/api/admin/config/draft" &&
        method === "GET"
      ) {
        const draft = await this.getDraftConfig();

        return reply({
          exists: !!draft,
          draft
        });
      }

      // Save draft JSON without publishing or affecting a running session.
      if (
        path === "/api/admin/config/draft" &&
        method === "PUT"
      ) {
        let config;

        try {
          const source = await request.text();
          config = parseConfigJson(source);
        } catch (error) {
          return reply({
            error: error.message
          }, 400);
        }

        const draft = await this.saveDraftConfig(config);
        const validation = validatePresentationConfig(config);

        return reply({
          ok: true,
          saved: true,
          draft,
          validation
        });
      }

      // Validate the saved draft without publishing it.
      if (
        path === "/api/admin/config/validate" &&
        method === "POST"
      ) {
        const draft = await this.getDraftConfig();

        if (!draft?.config) {
          return reply({
            error: "There is no saved draft to validate."
          }, 404);
        }

        const validation =
          validatePresentationConfig(draft.config);

        return reply({
          valid: validation.valid,
          errors: validation.errors
        });
      }

      // Publish only a valid saved draft.
      if (
        path === "/api/admin/config/publish" &&
        method === "POST"
      ) {
        try {
          const result = await this.publishDraftConfig();

          if (!result.published) {
            return reply({
              published: false,
              errors: result.errors
            }, 422);
          }

          return reply({
            ok: true,
            ...result
          });
        } catch (error) {
          return reply({
            error: error.message
          }, 400);
        }
      }

      return reply({
        error: "Unsupported configuration endpoint."
      }, 404);
    }


    // Administrator retrieves errors from the current presentation session.
    if (
      path === "/api/admin/session/errors" &&
      method === "GET"
    ) {
      const claims = await this.authenticate(request);

      if (claims?.role !== "admin") {
        return reply({
          error: "Administrator access required."
        }, 403);
      }

      const active = await this.state.storage.get("active");

      if (!active) {
        return reply({
          active: false,
          errors: []
        });
      }

      const errors =
        await this.state.storage.get("session:errors") || [];

      return reply({
        active: true,
        sessionId: active.sessionId,
        status: active.status,
        errors
      });
    }

	
	// Runner registration: claim a pending presentation session.
  

	if (
	  path === "/api/runner/register" &&
	  method === "POST"
	) {
	  const body = await readJson(request);
	  const active = await this.state.storage.get("active");

	  if (
		!body ||
		typeof body.sessionId !== "string" ||
		!active ||
		active.sessionId !== body.sessionId
	  ) {
		return reply({ error: "Invalid or expired session." }, 404);
	  }

	  if (active.runnerRegistered) {
		return reply({ error: "Session already claimed." }, 409);
	  }

	  if (
		!Number.isFinite(active.pendingExpiresAt) ||
		active.pendingExpiresAt <= Date.now()
	  ) {
		return reply({ error: "Session registration expired." }, 410);
	  }

	  const now = Date.now();
	  const expiresAt = now + 15 * 60 * 1000;
	  const startedAt = new Date(now).toISOString();

	  const updated = {
		...active,
		runnerRegistered: true,
		registeredAt: now,
		lastHeartbeat: now,
		expiresAt,
		startedAt,
		status: "running"
	  };

	  await this.state.storage.put("active", updated);

	  this.sessionId = active.sessionId;
	  this.startedAt = startedAt;

	  await this.state.storage.setAlarm(expiresAt);

	  // The replacement runner has successfully registered.
	  // Previous session errors can now be cleared.
	  await this.state.storage.delete("session:errors");

	  await this.savePresentationState("playing", 0, 0, {
		consecutiveSkippedChapters: 0,
		pausedReason: null
	  });

	  return reply({
		ok: true,
		expiresAt
	  });
	}




    // Runner retrieves the configuration pinned to its session.
    if (
      path === "/api/runner/config" &&
      method === "GET"
    ) {
      const sessionId = url.searchParams.get("sessionId");
      const active = await this.state.storage.get("active");
      const sessionConfig = await this.getSessionConfig();

      if (
        !active ||
        active.sessionId !== sessionId ||
        !active.runnerRegistered ||
        active.status === "stopping" ||
        active.expiresAt <= Date.now()
      ) {
        return reply({
          error: "Invalid or expired runner session."
        }, 409);
      }

      if (
        !sessionConfig ||
        !sessionConfig.config ||
        sessionConfig.version !== active.configVersion
      ) {
        return reply({
          error: "The session configuration is missing or does not match."
        }, 409);
      }

      return reply({
        version: sessionConfig.version,
        config: sessionConfig.config
      });
    }

    // Runner reports chapter execution and pause/resume events.

if (
  path === "/api/runner/chapter" &&
  method === "POST"
) {
  const body = await readJson(request);

  if (
    !body ||
    typeof body.sessionId !== "string" ||
    !Number.isInteger(body.chapterIndex) ||
    ![
      "started",
      "completed",
      "skipped",
      "paused",
      "resumed"
    ].includes(body.event) ||
    (
      body.elapsedMs !== undefined &&
      (
        !Number.isSafeInteger(body.elapsedMs) ||
        body.elapsedMs < 0 ||
        body.elapsedMs > 3600000
      )
    )
  ) {
    return reply({ error: "Invalid chapter event." }, 400);
  }

  const active = await this.state.storage.get("active");
  const sessionConfig = await this.getSessionConfig();
  const chapters = sessionConfig?.config?.chapters || [];

  if (
    !active ||
    active.sessionId !== body.sessionId ||
    !active.runnerRegistered ||
    active.status !== "running" ||
    active.expiresAt <= Date.now()
  ) {
    return reply({ error: "Invalid or expired runner session." }, 409);
  }

  if (
    body.chapterIndex < 0 ||
    body.chapterIndex >= chapters.length
  ) {
    return reply({ error: "Unknown chapter index." }, 400);
  }

  const result = await this.state.storage.transaction(async txn => {
    const current = await txn.get("active");

    if (
      !current ||
      current.sessionId !== body.sessionId ||
      current.status !== "running" ||
      current.expiresAt <= Date.now()
    ) {
      return { ok: false };
    }

    const saved = await txn.get("presentation") || {
      status: "playing",
      chapterIndex: 0,
      elapsedMs: 0,
      consecutiveSkippedChapters: 0
    };

    const errors = await txn.get("session:errors") || [];

    let status = saved.status || "playing";
    let consecutiveSkippedChapters =
      saved.consecutiveSkippedChapters || 0;
    let pausedReason = saved.pausedReason || null;

    if (body.event === "started") {
      status = "playing";
      pausedReason = null;

      await txn.put("presentation", {
        ...saved,
        status,
        chapterIndex: body.chapterIndex,
        elapsedMs: 0,
        updatedAt: Date.now(),
        pausedReason
      });
    }

    if (body.event === "completed") {
      status = "playing";
      consecutiveSkippedChapters = 0;
      pausedReason = null;

      const durationMs =
        chapters[body.chapterIndex].durationSeconds * 1000;

      const elapsedMs = Math.min(
        body.elapsedMs ?? 0,
        durationMs
      );

      await txn.put("presentation", {
        ...saved,
        status,
        chapterIndex: body.chapterIndex,
        elapsedMs,
        updatedAt: Date.now(),
        consecutiveSkippedChapters,
        pausedReason
      });
    }

    if (body.event === "skipped") {
      consecutiveSkippedChapters++;

      const error = {
        id: crypto.randomUUID(),
        type: "chapter_failure",
        chapterIndex: body.chapterIndex,
        chapterTitle: chapters[body.chapterIndex].title,
        message: typeof body.message === "string"
          ? body.message.slice(0, 1000)
          : "A chapter action failed.",
        timestamp: Date.now()
      };

      errors.push(error);

      await txn.put(
        "session:errors",
        errors.slice(-100)
      );

      if (consecutiveSkippedChapters >= 3) {
        status = "paused";
        pausedReason = "three_consecutive_skipped_chapters";
      }

      await txn.put("presentation", {
        ...saved,
        status,
        chapterIndex: body.chapterIndex,
        updatedAt: Date.now(),
        consecutiveSkippedChapters,
        pausedReason
      });
    }

    if (body.event === "paused") {
      status = "paused";
      pausedReason = "administrator_pause";

      await txn.put("presentation", {
        ...saved,
        status,
        updatedAt: Date.now(),
        pausedReason
      });
    }

    if (body.event === "resumed") {
      status = "playing";
      pausedReason = null;

      await txn.put("presentation", {
        ...saved,
        status,
        updatedAt: Date.now(),
        pausedReason
      });
    }

    return {
      ok: true,
      status,
      chapterIndex: body.chapterIndex,
      consecutiveSkippedChapters,
      pausedReason
    };
  });

  if (!result.ok) {
    return reply({
      error: "Runner session is no longer active."
    }, 409);
  }

  return reply(result);
}




    // Runner reports execution or system errors requiring a normal pause.
    if (
      path === "/api/runner/error" &&
      method === "POST"
    ) {
      const body = await readJson(request);

      if (
        !body ||
        typeof body.sessionId !== "string"
      ) {
        return reply({ error: "Invalid runner error report." }, 400);
      }

      const active = await this.state.storage.get("active");

      if (
        !active ||
        active.sessionId !== body.sessionId ||
        !active.runnerRegistered ||
        active.status !== "running" ||
        active.expiresAt <= Date.now()
      ) {
        return reply({ error: "Invalid or expired runner session." }, 409);
      }

      const message = typeof body.message === "string"
        ? body.message.slice(0, 1000)
        : "An execution or system error occurred.";

      const error = {
        id: crypto.randomUUID(),
        type: "execution_error",
        chapterIndex: Number.isInteger(body.chapterIndex)
          ? body.chapterIndex
          : null,
        message,
        timestamp: Date.now()
      };

      const result = await this.state.storage.transaction(async txn => {
        const current = await txn.get("active");

        if (
          !current ||
          current.sessionId !== body.sessionId ||
          current.status !== "running"
        ) {
          return false;
        }

        const errors = await txn.get("session:errors") || [];
        errors.push(error);

        await txn.put("session:errors", errors.slice(-100));

        const saved = await txn.get("presentation") || {
          status: "playing",
          chapterIndex: 0,
          elapsedMs: 0,
          consecutiveSkippedChapters: 0
        };

        await txn.put("presentation", {
          ...saved,
          status: "paused",
          updatedAt: Date.now(),
          pausedReason: "execution_error"
        });

        return true;
      });

      if (!result) {
        return reply({ error: "Runner session is no longer active." }, 409);
      }

      return reply({
        ok: true,
        status: "paused",
        pausedReason: "execution_error"
      });
    }


    // Runner security violation.
    if (
      path === "/api/runner/security-violation" &&
      method === "POST"
    ) {
      const body = await readJson(request);

      if (!body || typeof body.sessionId !== "string") {
        return reply({ error: "Invalid security violation request." }, 400);
      }

      const result = await this.state.storage.transaction(async txn => {
        const active = await txn.get("active");

        if (
          !active ||
          active.sessionId !== body.sessionId ||
          !active.runnerRegistered ||
          active.expiresAt <= Date.now()
        ) {
          return { ok: false };
        }

        if (active.status === "stopping") {
          return { ok: true, alreadyStopping: true };
        }

        await txn.put("active", {
          ...active,
          status: "stopping",
          stopReason: "security_violation"
        });

        await txn.delete("runner:frame");

        await txn.put("runner:command", {
          id: crypto.randomUUID(),
          action: "stop"
        });

        return { ok: true };
      });

      if (!result.ok) {
        return reply({ error: "Invalid or expired runner session." }, 409);
      }

      return reply({
        ok: true,
        status: "stopping"
      });
    }



    // Runner screenshot upload.
    if (
      path === "/api/runner/frame" &&
      method === "POST"
    ) {
      const sessionId = url.searchParams.get("sessionId");
      const active = await this.state.storage.get("active");

      if (
        !active ||
        active.sessionId !== sessionId ||
        !active.runnerRegistered ||
        active.expiresAt <= Date.now() ||
        active.status === "stopping"
      ) {
        return reply({ error: "Invalid or expired runner session." }, 409);
      }

      if (
        !(request.headers.get("content-type") || "")
          .toLowerCase()
          .startsWith("image/jpeg")
      ) {
        return reply({ error: "JPEG image required." }, 415);
      }

      const declaredSize = Number(request.headers.get("content-length") || 0);

      if (declaredSize > 1500000) {
        return reply({ error: "Screenshot is too large." }, 413);
      }

      const buffer = await request.arrayBuffer();

      if (buffer.byteLength === 0 || buffer.byteLength > 1500000) {
        return reply({ error: "Invalid screenshot size." }, 413);
      }

      // Revalidate and store atomically to prevent a stale
      // upload from restoring a screenshot after a violation.
      const stored = await this.state.storage.transaction(async txn => {
        const current = await txn.get("active");

        if (
          !current ||
          current.sessionId !== sessionId ||
          !current.runnerRegistered ||
          current.expiresAt <= Date.now() ||
          current.status === "stopping"
        ) {
          return false;
        }

        await txn.put(
          "runner:frame",
          new Uint8Array(buffer)
        );

        await txn.put("active", {
          ...current,
          lastHeartbeat: Date.now()
        });

        return true;
      });

      if (!stored) {
        return reply({ error: "Invalid or expired runner session." }, 409);
      }

      return reply({ ok: true });
    }



    // Runner command polling.
    if (
      path === "/api/runner/command" &&
      method === "GET"
    ) {
      const sessionId = url.searchParams.get("sessionId");
      const active = await this.state.storage.get("active");

      if (
        !active ||
        active.sessionId !== sessionId ||
        !active.runnerRegistered
      ) {
        return reply({ error: "Invalid runner session." }, 409);
      }

      if (active.expiresAt <= Date.now()) {
        return reply({ command: { action: "stop" } });
      }

      const command = await this.state.storage.get("runner:command");

      await this.state.storage.put("active", {
        ...active,
        lastHeartbeat: Date.now()
      });

      return reply({ command: command || null });
    }

    // Runner command acknowledgement.
    if (
      path === "/api/runner/command/ack" &&
      method === "POST"
    ) {
      const body = await readJson(request);
      const active = await this.state.storage.get("active");

      if (
        !body ||
        typeof body.sessionId !== "string" ||
        typeof body.commandId !== "string"
      ) {
        return reply({ error: "Invalid acknowledgement." }, 400);
      }

      if (
        !active ||
        active.sessionId !== body.sessionId ||
        !active.runnerRegistered ||
        active.expiresAt <= Date.now()
      ) {
        return reply({ error: "Invalid runner session." }, 409);
      }

      const command = await this.state.storage.get("runner:command");

      if (!command || command.id !== body.commandId) {
        return reply({ error: "Command not found." }, 404);
      }

      await this.state.storage.delete("runner:command");

      return reply({ ok: true, acknowledged: true });
    }


    if (
      path === "/api/runner/complete" &&
      method === "POST"
    ) {
      const body = await readJson(request);
      const active = await this.state.storage.get("active");

      if (!body || typeof body.sessionId !== "string") {
        return reply({ error: "Invalid completion request." }, 400);
      }

      if (!active || active.sessionId !== body.sessionId) {
        return reply({ ok: true, alreadyCompleted: true });
      }

      if (!active.runnerRegistered) {
        return reply({
          error: "Runner was not registered for this session."
        }, 409);
      }

      const reason =
        typeof body.reason === "string"
          ? body.reason.slice(0, 100)
          : "completed";

      // An unexpected runner failure preserves the session
      // and last screenshot for administrator inspection.
      if (reason === "error") {
        const message =
          "The browser runner terminated unexpectedly. " +
          "The existing browser session is no longer available.";

        await this.state.storage.put("active", {
          ...active,
          status: "runner_unavailable",
          runnerRegistered: false,
          runnerFailedAt: Date.now()
        });

        const errors =
          await this.state.storage.get("session:errors") || [];

        errors.push({
          id: crypto.randomUUID(),
          type: "runner_unavailable",
          chapterIndex: null,
          message,
          timestamp: Date.now()
        });

        await this.state.storage.put(
          "session:errors",
          errors.slice(-100)
        );

        const saved =
          await this.state.storage.get("presentation") || {};

        await this.state.storage.put("presentation", {
          ...saved,
          status: "paused",
          updatedAt: Date.now(),
          pausedReason: "runner_unavailable"
        });

        this.sessionId = active.sessionId;
        this.startedAt = active.startedAt || this.startedAt;

        return reply({
          ok: true,
          reason,
          runnerAvailable: false,
          screenshotPreserved: true
        });
      }

      // Normal completion, administrator stop and security
      // violation retain the existing cleanup behaviour.
      await this.state.storage.delete("active");
      await this.state.storage.delete("runner:frame");
      await this.state.storage.delete("runner:command");
      await this.state.storage.deleteAlarm();
      await this.state.storage.delete("presentation");
      await this.state.storage.delete("session:config");
      await this.state.storage.delete("session:errors");

      this.sessionId = null;
      this.startedAt = null;
      this.busy = false;

      await this.savePresentationState("idle", 0, 0);

      return reply({
        ok: true,
        reason
      });
    }

    // Administrator login.
    if (
      path === "/api/auth/admin/login" &&
      method === "POST"
    ) {
      return this.login(request, "admin");
    }

    // Visitor access-code login.
    if (
      path === "/api/auth/viewer/login" &&
      method === "POST"
    ) {
      return this.login(request, "viewer");
    }

    // Logout.
    if (
      path === "/api/auth/logout" &&
      method === "POST"
    ) {
      return reply(
        { ok: true },
        200,
        { "set-cookie": clearSessionCookie() }
      );
    }

    // Check current login.
    if (
      path === "/api/auth/me" &&
      method === "GET"
    ) {
      const claims = await this.authenticate(request);

      if (!claims) {
        return reply({ authenticated: false }, 401);
      }

      return reply({
        authenticated: true,
        role: claims.role,
        expiresAt: claims.exp
      });
    }
	// Shared presentation timeline: viewers and administrators.
    if (
      path === "/api/presentation/state" &&
      method === "GET"
    ) {
      const claims = await this.authenticate(request);

      if (!claims) {
        return reply({ error: "Authentication required." }, 401);
      }

      const presentation = await this.getPresentationState();

      const activeSession = await this.state.storage.get("active");

      return reply({
        ...presentation,
        active: !!activeSession,
        sessionStatus: activeSession?.status || "idle",
        startedAt: this.startedAt
      });
    }


    if (
      path === "/api/presentation/control" &&
      method === "POST"
    ) {
      const claims = await this.authenticate(request);

      if (claims?.role !== "admin") {
        return reply({
          error: "Administrator access required."
        }, 403);
      }

      const body = await readJson(request);
      const action = body?.action;

      const active = await this.state.storage.get("active");

      if (
        !active ||
        !active.runnerRegistered ||
        active.expiresAt <= Date.now() ||
        active.status === "stopping"
      ) {
        return reply({
          error: "No active browser presentation."
        }, 409);
      }

      const current = await this.getPresentationState();
      const sessionConfig = await this.getSessionConfig();
      const chapters = sessionConfig?.config?.chapters || [];

      if (!chapters.length) {
        return reply({
          error: "No chapters are configured for this session."
        }, 409);
      }

      let command;

      if (action === "pause") {
        if (current.status !== "playing") {
          return reply({
            error: "Presentation is not playing."
          }, 409);
        }

        command = { action: "pause" };

      } else if (action === "resume") {
        if (current.status !== "paused") {
          return reply({
            error: "Presentation is not paused."
          }, 409);
        }

        command = { action: "resume" };

      } else if (
        action === "previous" ||
        action === "next"
      ) {
        if (current.status === "idle") {
          return reply({
            error: "No active presentation."
          }, 409);
        }

        const chapterIndex = Math.max(
          0,
          Math.min(
            chapters.length - 1,
            current.chapterIndex +
              (action === "next" ? 1 : -1)
          )
        );

        command = {
          action: "goToChapter",
          chapterIndex
        };

      } else if (action === "restart") {
        command = {
          action: "goToChapter",
          chapterIndex: 0
        };

      } else {
        return reply({
          error: "Unsupported presentation control."
        }, 400);
      }

      // Do not overwrite an unprocessed browser command.
      const existingCommand =
        await this.state.storage.get("runner:command");

      if (existingCommand) {
        return reply({
          error: "A browser command is already waiting. Please try again shortly."
        }, 409);
      }

      command.id = crypto.randomUUID();

      await this.state.storage.put(
        "runner:command",
        command
      );

      return reply({
        ok: true,
        queued: true,
        commandId: command.id,
        action,
        chapterIndex: command.chapterIndex ?? current.chapterIndex
      }, 202);
    }

    // Session status: authenticated visitors and administrators.
    if (
      path === "/api/session/status" &&
      method === "GET"
    ) {
      const claims = await this.authenticate(request);

      if (!claims) {
        return reply({
          error: "Authentication required."
        }, 401);
      }

      return reply({
        active: !!this.sessionId,
        startedAt: this.startedAt
      });
    }
    // Screenshot: authenticated visitors and administrators.
    if (
      path === "/api/session/frame" &&
      method === "GET"
    ) {
      const claims = await this.authenticate(request);

      if (!claims) {
        return reply({
          error: "Authentication required."
        }, 401);
      }

      const active = await this.state.storage.get("active");

      if (
	  !active ||
	  !active.runnerRegistered ||
	  active.expiresAt <= Date.now() ||
	  active.status === "stopping"
      ) {
        return reply({
          error: "No active browser presentation."
        }, 404);
      }

      const frame = await this.state.storage.get("runner:frame");

      if (!frame) {
        return reply({
          error: "The browser has not uploaded its first screenshot yet."
        }, 503);
      }

      return new Response(frame, {
        headers: {
          "content-type": "image/jpeg",
          "cache-control": "no-store, no-cache, must-revalidate",
          "x-content-type-options": "nosniff"
        }
      });
    }

    // Start browser: administrator only.

	if (
	  path === "/api/session/start" &&
	  method === "POST"
	) {
	  const claims = await this.authenticate(request);

	  if (claims?.role !== "admin") {
		return reply({
		  error: "Administrator access required."
		}, 403);
	  }

	  const existingActive =
		await this.state.storage.get("active");

	  // Only an unavailable browser runner may be replaced.
	  const replacingUnavailable =
		existingActive?.status === "runner_unavailable" &&
		existingActive.runnerRegistered === false;

	  if (
		!replacingUnavailable &&
		(
		  this.busy ||
		  this.sessionId ||
		  existingActive
		)
	  ) {
		return reply({
		  error: "Another presentation is already active. Stop it before starting another."
		}, 409);
	  }

	  // Require a valid published configuration before launching Chromium.
	  const published = await this.getPublishedConfig();

	  if (!published?.config) {
		return reply({
		  error: "Presentation 1 has no published configuration. Save, validate and publish a configuration first."
		}, 409);
	  }

	  const validation =
		validatePresentationConfig(published.config);

	  if (!validation.valid) {
		return reply({
		  error: "The published configuration is invalid. Publish a corrected configuration first.",
		  errors: validation.errors
		}, 409);
	  }

	  this.busy = true;

	  const sessionId = crypto.randomUUID();
	  const now = Date.now();
	  const pendingExpiresAt = now + 10 * 60 * 1000;

	  try {
		if (replacingUnavailable) {
		  // Remove the failed browser session before creating its replacement.
		  await this.state.storage.delete("active");
		  await this.state.storage.delete("runner:frame");
		  await this.state.storage.delete("runner:command");
		  await this.state.storage.delete("session:config");
		  await this.state.storage.deleteAlarm();

		  this.sessionId = null;
		  this.startedAt = null;
		}

		// Pin this exact published version for the new session.
		const sessionConfig =
		  await this.pinPublishedConfigToSession();

		this.sessionId = sessionId;
		this.startedAt = null;

		await this.state.storage.put("active", {
		  sessionId,
		  configVersion: sessionConfig.version,
		  runnerRegistered: false,
		  pendingExpiresAt,
		  status: "pending"
		});

		await this.state.storage.setAlarm(pendingExpiresAt);
		await this.savePresentationState("idle", 0, 0);

		await this.dispatchWorkflow(sessionId);

		return reply({
		  active: true,
		  status: "pending",
		  configVersion: sessionConfig.version,
		  startedAt: null
		}, 202);

	  } catch (error) {
		await this.state.storage.delete("active");
		await this.state.storage.delete("session:config");
		await this.state.storage.delete("runner:frame");
		await this.state.storage.delete("runner:command");
		await this.state.storage.deleteAlarm();

		this.sessionId = null;
		this.startedAt = null;

		await this.savePresentationState("idle", 0, 0);

		return reply({
		  error: error.message
		}, 502);

	  } finally {
		this.busy = false;
	  }
	}


    // Stop browser: administrator only.
    if (
      path === "/api/session/stop" &&
      method === "POST"
    ) {
      const claims = await this.authenticate(request);

      if (claims?.role !== "admin") {
        return reply({
          error: "Administrator access required."
        }, 403);
      }

      if (this.busy) {
        return reply({
          error: "The presentation is currently starting. Please wait."
        }, 409);
      }

      const active = await this.state.storage.get("active");

      if (!active) {
        return reply({
          active: false
        });
      }

      if (!active.runnerRegistered) {
        return reply({
          error: "The browser runner has not registered yet. Please wait."
        }, 409);
      }

      if (active.expiresAt <= Date.now()) {
        return reply({
          error: "The presentation session has expired."
        }, 409);
      }

      await this.state.storage.put("runner:command", {
        id: crypto.randomUUID(),
        action: "stop"
      });

      await this.state.storage.put("active", {
        ...active,
        status: "stopping"
      });
	  // Immediately remove the last visitor-visible screenshot.
	  await this.state.storage.delete("runner:frame");

      return reply({
        active: true,
        status: "stopping"
      });
    }
    // Browser interaction: administrator only.
    if (
      path === "/api/session/action" &&
      method === "POST"
    ) {
      const claims = await this.authenticate(request);

      if (claims?.role !== "admin") {
        return reply({
          error: "Administrator access required."
        }, 403);
      }

      const active = await this.state.storage.get("active");

      if (
        !active ||
        !active.runnerRegistered ||
        active.expiresAt <= Date.now() ||
        active.status === "stopping"
      ) {
        return reply({
          error: "No active browser presentation."
        }, 409);
      }

      const body = await readJson(request);

      if (
        !body ||
        !["click", "scroll", "key"].includes(body.action)
      ) {
        return reply({
          error: "Unsupported action."
        }, 400);
      }

      if (body.action === "click") {
        if (
          !Number.isFinite(body.x) ||
          !Number.isFinite(body.y) ||
          body.x < 0 ||
          body.y < 0 ||
          body.x > 1440 ||
          body.y > 900
        ) {
          return reply({ error: "Invalid click coordinates." }, 400);
        }
      }

      if (body.action === "scroll") {
        if (
          !Number.isFinite(body.deltaY) ||
          Math.abs(body.deltaY) > 2000
        ) {
          return reply({ error: "Invalid scroll distance." }, 400);
        }
      }

      if (body.action === "key") {
        const allowedKeys = [
          "Enter",
          "Escape",
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight",
          "PageUp",
          "PageDown",
          "Home",
          "End",
          "Space"
        ];

        if (!allowedKeys.includes(body.key)) {
          return reply({ error: "Unsupported key." }, 400);
        }
      }

      const existingCommand = await this.state.storage.get("runner:command");

      if (existingCommand) {
        return reply({
          error: "A browser command is already waiting."
        }, 409);
      }

      const command = {
        id: crypto.randomUUID(),
        action: body.action
      };

      if (body.action === "click") {
        command.x = body.x;
        command.y = body.y;
      } else if (body.action === "scroll") {
        command.deltaY = body.deltaY;
      } else if (body.action === "key") {
        command.key = body.key;
      }

      await this.state.storage.put("runner:command", command);

      return reply({
        ok: true,
        queued: true,
        commandId: command.id
      }, 202);
    }
    return reply({ error: "Not found." }, 404);
  }

  async browser(path, init = {}) {
    if (
      !this.env.BROWSER_SERVICE_URL ||
      !this.env.BROWSER_SERVICE_TOKEN
    ) {
      throw new Error(
        "Browser service is not configured. Set BROWSER_SERVICE_URL and BROWSER_SERVICE_TOKEN secrets."
      );
    }

    const headers = new Headers(init.headers || {});

    headers.set(
      "authorization",
      `Bearer ${this.env.BROWSER_SERVICE_TOKEN}`
    );

    if (init.body) {
      headers.set("content-type", "application/json");
    }

    const response = await fetch(
      this.env.BROWSER_SERVICE_URL.replace(/\/$/, "") + path,
      {
        ...init,
        headers,
        signal: AbortSignal.timeout(30000)
      }
    );

    if (!response.ok) {
      throw new Error(
        await response.text() ||
        `Browser service error ${response.status}`
      );
    }

    return (
      response.headers.get("content-type") || ""
    ).includes("application/json")
      ? response.json()
      : response.arrayBuffer();
  }
 
	async alarm() {
	  const active = await this.state.storage.get("active");

	  if (!active) {
		this.sessionId = null;
		this.startedAt = null;
		this.busy = false;
		return;
	  }

	  const now = Date.now();

	  // Preserve failed runner sessions for administrator inspection.
	  if (active.status === "runner_unavailable") {
		this.sessionId = active.sessionId;
		this.startedAt = active.startedAt || null;
		this.busy = false;

		// No further expiry alarm is needed for an unavailable runner.
		// Its screenshot and error history remain stored.
		return;
	  }

	  // Pending runner registration timeout.
	  if (!active.runnerRegistered) {
		if (
		  Number.isFinite(active.pendingExpiresAt) &&
		  active.pendingExpiresAt <= now
		) {
		  await this.state.storage.delete("active");
		  await this.state.storage.delete("runner:frame");
		  await this.state.storage.delete("runner:command");
		  await this.state.storage.delete("session:config");
		  await this.state.storage.delete("presentation");

		  this.sessionId = null;
		  this.startedAt = null;
		  this.busy = false;

		  await this.savePresentationState("idle", 0, 0);
		  return;
		}

		this.sessionId = active.sessionId;
		this.startedAt = null;

		await this.state.storage.setAlarm(active.pendingExpiresAt);
		return;
	  }

	  // Registered runner session expiry.
	  if (
		Number.isFinite(active.expiresAt) &&
		active.expiresAt <= now
	  ) {
		await this.state.storage.delete("active");
		await this.state.storage.delete("runner:frame");
		await this.state.storage.delete("runner:command");
		await this.state.storage.delete("session:config");
		await this.state.storage.delete("presentation");
		await this.state.storage.delete("session:errors");

		this.sessionId = null;
		this.startedAt = null;
		this.busy = false;

		await this.savePresentationState("idle", 0, 0);
		return;
	  }

	  this.sessionId = active.sessionId;
	  this.startedAt = active.startedAt;

	  await this.state.storage.setAlarm(active.expiresAt);
	}

}
