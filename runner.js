
import { chromium } from "playwright";

const WORKER_URL = (
  process.env.CLOUDFLARE_WORKER_URL ||
  "https://showcase-platform.astronomicaltime.workers.dev"
).replace(/\/$/, "");

const SESSION_ID = process.env.SESSION_ID;
const RUNNER_TOKEN = process.env.RUNNER_AUTH_TOKEN;

const VIEWPORT = { width: 1440, height: 900 };
const FRAME_INTERVAL_MS = 850;
const SESSION_LIMIT_MS = 15 * 60 * 1000;

const ALLOWED_WEBSITE_HOSTS = new Set([
  "astronomicaltime.com",
  "www.astronomicaltime.com"
]);

function isWebsiteAuthorised(value) {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      ALLOWED_WEBSITE_HOSTS.has(url.hostname.toLowerCase()) &&
      (!url.port || url.port === "443") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

if (!SESSION_ID || !RUNNER_TOKEN) {
  throw new Error("SESSION_ID or RUNNER_AUTH_TOKEN is missing.");
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${RUNNER_TOKEN}`);

  if (options.json) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${WORKER_URL}${path}`, {
    ...options,
    headers,
    cache: "no-store"
  });

  if (response.status === 204) return null;

  if (!response.ok) {
    throw new Error(
      `Cloudflare request failed (${response.status}): ${await response.text()}`
    );
  }

  if ((response.headers.get("content-type") || "").includes("application/json")) {
    return response.json();
  }

  return response.arrayBuffer();
}

async function register() {
  return api("/api/runner/register", {
    method: "POST",
    json: true,
    body: JSON.stringify({ sessionId: SESSION_ID })
  });
}

async function getRunnerConfig() {
  const result = await api(
    `/api/runner/config?sessionId=${encodeURIComponent(SESSION_ID)}`
  );

  if (!result?.config || !Array.isArray(result.config.chapters)) {
    throw new Error("The published presentation configuration is invalid.");
  }

  return result.config;
}

async function uploadFrame(page, isBlocked = () => false) {
  if (isBlocked()) return false;

  const frame = await page.screenshot({
    type: "jpeg",
    quality: 75,
    animations: "disabled"
  });

  // Check again because an unauthorised navigation
  // may have occurred while the screenshot was captured.
  if (isBlocked()) return false;

  await api(
    `/api/runner/frame?sessionId=${encodeURIComponent(SESSION_ID)}`,
    {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: frame
    }
  );

  return true;
}

async function getCommand() {
  return api(
    `/api/runner/command?sessionId=${encodeURIComponent(SESSION_ID)}`
  );
}

async function acknowledgeCommand(commandId) {
  return api("/api/runner/command/ack", {
    method: "POST",
    json: true,
    body: JSON.stringify({
      sessionId: SESSION_ID,
      commandId
    })
  });
}

function getActionLocator(page, action) {
  if (action.frameSelector !== undefined) {
    if (
      typeof action.frameSelector !== "string" ||
      !action.frameSelector.trim()
    ) {
      throw new Error("Invalid frameSelector.");
    }

    return page
      .frameLocator(action.frameSelector)
      .locator(action.selector);
  }

  return page.locator(action.selector);
}

async function executeChapterAction(page, action, settings = {}) {
  if (!action || typeof action !== "object") {
    throw new Error("Invalid chapter action.");
  }

  const timeoutMs = Number.isInteger(action.timeoutMs)
    ? action.timeoutMs
    : settings.defaultActionTimeoutMs || 10000;

  switch (action.type) {
    case "navigate": {
      if (!isWebsiteAuthorised(action.url)) {
        throw new Error("Chapter navigation URL is not authorised.");
      }

      await page.goto(action.url, {
        waitUntil: "domcontentloaded",
        timeout: timeoutMs
      });
      break;
    }

    case "waitForElement": {
      if (typeof action.selector !== "string" || !action.selector.trim()) {
        throw new Error("waitForElement requires a selector.");
      }

      await getActionLocator(page, action).waitFor({
        state: "visible",
        timeout: timeoutMs
      });
      break;
    }

    case "scrollIntoView": {
      if (typeof action.selector !== "string" || !action.selector.trim()) {
        throw new Error("scrollIntoView requires a selector.");
      }

      await getActionLocator(page, action).scrollIntoViewIfNeeded({
        timeout: timeoutMs
      });
      break;
    }

    case "click": {
      if (typeof action.selector !== "string" || !action.selector.trim()) {
        throw new Error("click requires a selector.");
      }

      await getActionLocator(page, action).click({
        timeout: timeoutMs
      });
      break;
    }

    case "selectOption": {
      if (typeof action.selector !== "string" || !action.selector.trim()) {
        throw new Error("selectOption requires a selector.");
      }

      if (
        typeof action.value !== "string" &&
        typeof action.value !== "object"
      ) {
        throw new Error("selectOption requires a valid option value.");
      }

      await getActionLocator(page, action).selectOption(
        action.value,
        { timeout: timeoutMs }
      );
      break;
    }

    case "wait": {
      const ms = Number.isInteger(action.ms)
        ? action.ms
        : settings.defaultWaitMs || 0;

      if (ms < 0 || ms > 30000) {
        throw new Error("Wait duration is outside the permitted range.");
      }

      await delay(ms);
      break;
    }

    case "scrollTo": {
      const x = Number.isFinite(action.x) ? action.x : 0;
      const y = Number.isFinite(action.y) ? action.y : 0;

      if (
        x < 0 || y < 0 ||
        x > 100000 || y > 100000
      ) {
        throw new Error("Scroll coordinates are outside the permitted range.");
      }

      await page.evaluate(
        ({ x, y }) => window.scrollTo(x, y),
        { x, y }
      );
      break;
    }

    case "resetScroll": {
      await page.evaluate(() => window.scrollTo(0, 0));
      break;
    }

    default:
      throw new Error(`Unsupported chapter action: ${String(action.type)}`);
  }
}

async function executeCommand(page, command) {
  if (!command || !command.action) return false;

  switch (command.action) {
    case "click": {
      const x = Math.max(0, Math.min(1439, Number(command.x) || 0));
      const y = Math.max(0, Math.min(899, Number(command.y) || 0));
      await page.mouse.click(x, y);
      break;
    }

    case "scroll": {
      const deltaY = Math.max(
        -1000,
        Math.min(1000, Number(command.deltaY) || 0)
      );
      await page.mouse.wheel(0, deltaY);
      break;
    }

    case "key": {
      const allowed = new Set([
        "Enter", "Escape",
        "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
        "PageDown", "PageUp", "Home", "End", "Space"
      ]);

      if (!allowed.has(command.key)) {
        throw new Error("Unsupported keyboard command.");
      }

      await page.keyboard.press(
        command.key === "Space" ? " " : command.key
      );
      break;
    }

    case "stop":
      return true;

    default:
      throw new Error("Unsupported browser command.");
  }

  return false;
}

async function reportChapterEvent(
  chapterIndex,
  event,
  message = "",
  elapsedMs = null
) {
  return api("/api/runner/chapter", {
    method: "POST",
    json: true,
    body: JSON.stringify({
      sessionId: SESSION_ID,
      chapterIndex,
      event,
      message: String(message).slice(0, 1000),
      ...(Number.isFinite(elapsedMs)
        ? { elapsedMs: Math.max(0, Math.floor(elapsedMs)) }
        : {})
    })
  });
}


async function reportExecutionError(error, chapterIndex = null) {
  const message = error?.message || String(error);

  return api("/api/runner/error", {
    method: "POST",
    json: true,
    body: JSON.stringify({
      sessionId: SESSION_ID,
      chapterIndex,
      message: String(message).slice(0, 1000)
    })
  });
}


async function runChapter(
  page,
  chapter,
  chapterIndex,
  settings = {},
  chapterStartedAt = Date.now()
) {
  console.log(
    `Starting chapter ${chapterIndex + 1}: ${chapter.title}`
  );

  await reportChapterEvent(chapterIndex, "started");

  const actions = Array.isArray(chapter.actions)
    ? chapter.actions
    : [];

  for (let actionIndex = 0; actionIndex < actions.length; actionIndex++) {
    const action = actions[actionIndex];

    try {
      console.log(
        `Chapter ${chapterIndex + 1}, action ${actionIndex + 1}: ${action.type}`
      );

      await executeChapterAction(page, action, settings);

    } catch (error) {
      const message =
        `Action ${actionIndex + 1} (${action?.type || "unknown"}) failed: ` +
        (error?.message || String(error));

      console.error(
        `Chapter ${chapterIndex + 1} skipped:`,
        message
      );

      const result = await reportChapterEvent(
        chapterIndex,
        "skipped",
        message
      );

      return {
        completed: false,
        skipped: true,
        pauseRequired: result?.status === "paused",
        result
      };
    }
  }

  const elapsedMs = Date.now() - chapterStartedAt;

  const result = await reportChapterEvent(
    chapterIndex,
    "completed",
    "",
    elapsedMs
  );

  console.log(
    `Chapter ${chapterIndex + 1} actions completed successfully.`
  );

  return {
    completed: true,
    skipped: false,
    pauseRequired: false,
    result
  };
}




async function main() {
  let browser;
  let reason = "completed";
  let registered = false;
  let securityViolation = false;
  let securityViolationDestination = null;
  let page = null;
  let chapters = [];
  let settings = {};
  let chapterIndex = 0;
  let paused = false;
  let runnerError = false;

  const reportSecurityViolation = async destination => {
    if (!registered) return;

    try {
      await api("/api/runner/security-violation", {
        method: "POST",
        json: true,
        body: JSON.stringify({
          sessionId: SESSION_ID,
          destination: String(destination).slice(0, 2048)
        })
      });

      console.error("Cloudflare blocked the presentation session.");
    } catch (error) {
      console.error("Could not report security violation:", error);
    }
  };

async function processCommand(command) {
  if (!command) {
    return { stop: false, chapterChanged: false };
  }

  let result = {
    stop: false,
    chapterChanged: false
  };

  switch (command.action) {
    case "pause":
      paused = true;

      await reportChapterEvent(
        chapterIndex,
        "paused"
      );

      console.log("Presentation paused by administrator.");
      break;

    case "resume":
      paused = false;

      await reportChapterEvent(
        chapterIndex,
        "resumed"
      );

      console.log("Presentation resumed by administrator.");
      break;

    case "goToChapter": {
      const target = command.chapterIndex;

      if (
        !Number.isInteger(target) ||
        target < 0 ||
        target >= chapters.length
      ) {
        throw new Error("Invalid chapter navigation command.");
      }

      chapterIndex = target;
      paused = false;
      result.chapterChanged = true;

      console.log(
        `Administrator selected chapter ${chapterIndex + 1}.`
      );
      break;
    }

    case "click":
    case "scroll":
    case "key":
      result.stop = await executeCommand(page, command);
      break;

    case "stop":
      result.stop = true;
      break;

    default:
      throw new Error(
        `Unsupported administrator command: ${command.action}`
      );
  }

  return result;
}

  async function checkCommand() {
  const result = await getCommand();
  const command = result?.command;

  if (!command) {
    return {
      stop: false,
      chapterChanged: false
    };
  }

  const outcome = await processCommand(command);

  if (command.id) {
    await acknowledgeCommand(command.id);
  }

  return outcome;
}

	async function waitForChapterDuration(
	  page,
	  chapter,
	  chapterStartedAt,
	  deadline
	) {
	  const durationMs =
		Number(chapter.durationSeconds) * 1000;

	  let remainingMs = Math.max(
		0,
		durationMs - (Date.now() - chapterStartedAt)
	  );

	  let lastTick = Date.now();

	  while (remainingMs > 0 && Date.now() < deadline) {
		if (securityViolation) {
		  return {
			stop: true,
			reason: "security_violation"
		  };
		}

		if (paused) {
		  const pauseResult = await pauseLoop(deadline);

		  if (pauseResult === "stop") {
			return {
			  stop: true,
			  reason
			};
		  }
		  
		  if (pauseResult === "chapter_changed") {
			  return {
				stop: false,
				chapterChanged: true
			  };
			}

		  // Time spent paused does not count towards chapter duration.
		  lastTick = Date.now();
		  continue;
		}

		await uploadFrame(page, () => securityViolation);

		if (securityViolation) {
		  return {
			stop: true,
			reason: "security_violation"
		  };
		}

		const outcome = await checkCommand();

		if (outcome.stop) {
		  return {
			stop: true,
			reason: "administrator_stop"
		  };
		}

		if (securityViolation) {
		  return {
			stop: true,
			reason: "security_violation"
		  };
		}

		if (outcome.chapterChanged) {
		  return {
			stop: false,
			chapterChanged: true
		  };
		}

		if (paused) {
		  const pauseResult = await pauseLoop(deadline);

		  if (pauseResult === "stop") {
			return {
			  stop: true,
			  reason
			};
		  }
		  
		  if (pauseResult === "chapter_changed") {
			  return {
				stop: false,
				chapterChanged: true
			  };
			}

		  lastTick = Date.now();
		  continue;
		}

		const now = Date.now();

		remainingMs -= now - lastTick;
		lastTick = now;

		if (remainingMs <= 0) {
		  break;
		}

		await delay(
		  Math.min(FRAME_INTERVAL_MS, remainingMs)
		);
	  }

	  return {
		stop: false,
		chapterChanged: false
	  };
	}



async function pauseLoop(deadline) {
  console.log("Entering normal presentation pause.");

  while (Date.now() < deadline) {
    if (securityViolation) {
      reason = "security_violation";
      return "stop";
    }

    await uploadFrame(page, () => securityViolation);

    if (securityViolation) {
      reason = "security_violation";
      return "stop";
    }

    const outcome = await checkCommand();

    if (outcome.stop) {
      reason = "administrator_stop";
      return "stop";
    }

    if (outcome.chapterChanged) {
      console.log(
        "Leaving pause for administrator-selected chapter."
      );
      return "chapter_changed";
    }

    if (!paused) {
      console.log("Leaving presentation pause.");
      return "resume";
    }

    await delay(FRAME_INTERVAL_MS);
  }

  reason = "completed";
  return "stop";
}


  try {
    console.log("Launching central Chromium browser...");

    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"]
    });

    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      serviceWorkers: "block"
    });

    page = await context.newPage();
		    // Temporary browser diagnostics for Presentation 1.
    page.on("console", message => {
      if (message.type() === "error") {
        console.error(
          "[BROWSER CONSOLE ERROR]",
          message.text()
        );
      }
    });

    page.on("pageerror", error => {
      console.error(
        "[BROWSER PAGE ERROR]",
        error.message
      );
    });

    page.on("requestfailed", request => {
      console.error(
        "[BROWSER REQUEST FAILED]",
        request.url(),
        request.failure()?.errorText || "Unknown failure"
      );
    });

    page.on("response", response => {
      if (response.status() >= 400) {
        console.error(
          "[BROWSER HTTP ERROR]",
          response.status(),
          response.url()
        );
      }
    });

    // Enforce the website allowlist for every browser navigation.
    await context.route("**/*", async route => {
      const request = route.request();

      if (securityViolation) {
        return route.abort("blockedbyclient");
      }

      if (!request.isNavigationRequest()) {
        return route.continue();
      }

      const destination = request.url();

      if (!isWebsiteAuthorised(destination)) {
        securityViolation = true;
        securityViolationDestination = destination;

        console.error(
          "BLOCKED UNAUTHORISED NAVIGATION:",
          destination
        );

        await route.abort("blockedbyclient");
        await reportSecurityViolation(destination);
        return;
      }

      return route.continue();
    });

    // Keep the presentation restricted to one browser tab.
    context.on("page", newPage => {
      if (newPage !== page) {
        console.warn("Closing an additional browser page.");
        newPage.close().catch(() => {});
      }
    });

    console.log("Opening Astronomical Time...");

    await page.goto("https://astronomicaltime.com", {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });

    const session = await register();
    registered = true;

    if (securityViolation) {
      reason = "security_violation";
      await reportSecurityViolation(securityViolationDestination);
      return;
    }

    const expiresAt = Number(session.expiresAt);

    if (!Number.isFinite(expiresAt)) {
      throw new Error("Cloudflare returned an invalid session expiry.");
    }

    const deadline = Math.min(
      expiresAt,
      Date.now() + SESSION_LIMIT_MS
    );

    // Retrieve the configuration pinned to this session.
    const config = await getRunnerConfig();

    chapters = config.chapters;
    settings = config.settings || {};

    if (!chapters.length) {
      throw new Error("The presentation has no configured chapters.");
    }

    console.log(
      `Loaded ${chapters.length} configured chapters.`
    );

    // Execute chapters until completion, pause, or administrator stop.

	while (
	  chapterIndex < chapters.length &&
	  Date.now() < deadline
	) {
	  if (securityViolation) {
		reason = "security_violation";
		break;
	  }

	  // Process administrator commands before starting a chapter.
	  const outcome = await checkCommand();

	  if (outcome.stop) {
		reason = "administrator_stop";
		break;
	  }

	  if (paused) {
		const pauseResult = await pauseLoop(deadline);

		if (pauseResult === "stop") break;

		continue;
	  }

	  await uploadFrame(page, () => securityViolation);

	  if (securityViolation) {
		reason = "security_violation";
		break;
	  }

	  const chapter = chapters[chapterIndex];

	  // Duration starts when chapter execution begins.
	  const chapterStartedAt = Date.now();

	  let result;

	  try {
		result = await runChapter(
		  page,
		  chapter,
		  chapterIndex,
		  settings,
		  chapterStartedAt
		);
	  } catch (error) {
		console.error("Chapter execution system error:", error);

		await reportExecutionError(
		  error,
		  chapterIndex
		);

		paused = true;

		const pauseResult = await pauseLoop(deadline);

		if (pauseResult === "stop") break;

		continue;
	  }

	  if (securityViolation) {
		reason = "security_violation";
		break;
	  }

	  // Three consecutive skipped chapters require a normal pause.
	  if (result.pauseRequired) {
		chapterIndex++;
		paused = true;

		console.warn(
		  "Three consecutive chapters were skipped. Presentation paused."
		);

		const pauseResult = await pauseLoop(deadline);

		if (pauseResult === "stop") break;

		continue;
	  }

	  // A failed chapter is skipped without waiting for its duration.
	  if (result.skipped) {
		chapterIndex++;
		continue;
	  }

	  if (result.completed) {
		// Keep successful chapters visible for their configured duration.
		const durationResult = await waitForChapterDuration(
		  page,
		  chapter,
		  chapterStartedAt,
		  deadline
		);

		if (durationResult.stop) {
		  reason = durationResult.reason;
		  break;
		}

		// Administrator navigation overrides automatic advancement.
		if (durationResult.chapterChanged) {
		  continue;
		}

		chapterIndex++;
	  }

	  await uploadFrame(page, () => securityViolation);

	  if (securityViolation) {
		reason = "security_violation";
		break;
	  }

	  await delay(FRAME_INTERVAL_MS);
	}


    if (
      chapterIndex >= chapters.length &&
      reason === "completed"
    ) {
      console.log("All configured chapters have finished.");
    } else if (Date.now() >= deadline) {
      console.log("The 15-minute browser session has ended.");
    }

  } catch (error) {
    console.error("Browser runner error:", error);

    if (securityViolation) {
      reason = "security_violation";
    } else {
      reason = "error";
      process.exitCode = 1;

      // Report unexpected execution/system errors.
      if (registered) {
        try {
          await reportExecutionError(
            error,
            chapterIndex < chapters.length ? chapterIndex : null
          );
        } catch (reportError) {
          console.error(
            "Could not report execution error:",
            reportError
          );
        }
      }
    }

  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }

    if (registered) {
      try {
        await api("/api/runner/complete", {
          method: "POST",
          json: true,
          body: JSON.stringify({
            sessionId: SESSION_ID,
            reason
          })
        });

        console.log("Runner completion reported to Cloudflare.");

      } catch (error) {
        console.error(
          "Could not report runner completion:",
          error
        );
        process.exitCode = 1;
      }
    } else {
      console.log(
        "Runner did not register; no completion request was sent."
      );
    }
  }
}

await main();

