
"use strict";

// ============================================================
// COSMIC EVENT PROCESSOR — MILESTONE 2
// Multi-event registry
// ============================================================

// Lower number = higher priority.
const PRIORITY = Object.freeze({
    GRAVITATIONAL_WAVE: 1,
    CORE_COLLAPSE_SUPERNOVA: 2,
    HIGH_ENERGY_TRANSIENT: 3,
	NEUTRINO_ALERT: 4
});


const EVENT_TTL_MS =
    Number(process.env.COSMIC_EVENT_TTL_MS) > 0
        ? Number(process.env.COSMIC_EVENT_TTL_MS)
        : 24 * 60 * 60 * 1000;


// Registry key: source facility + event ID.
// This prevents unrelated networks with identical IDs
// from overwriting one another.
const eventRegistry = new Map();

// ------------------------------------------------------------
// Validate and normalize a date
// ------------------------------------------------------------

function normalizeDate(value) {
    if (!value) return null;

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return null;
    }

    return date.toISOString();
}

// ------------------------------------------------------------
// Normalize event status
// ------------------------------------------------------------

function normalizeStatus(value) {
    return String(value || "DETECTED")
        .trim()
        .toUpperCase();
}

// ------------------------------------------------------------
// Build a unique registry key
// ------------------------------------------------------------

function makeEventKey(id, facility) {
    return `${String(facility || "Unknown")
        .trim()
        .toLowerCase()}::${String(id).trim()}`;
}

// ------------------------------------------------------------
// Normalize an incoming event
// ------------------------------------------------------------

function normalizeNotice(notice) {
    if (
        !notice ||
        typeof notice !== "object" ||
        Array.isArray(notice)
    ) {
        throw new Error("Invalid cosmic event.");
    }

    const type = String(notice.type || "")
        .trim()
        .toUpperCase();

    if (!Object.prototype.hasOwnProperty.call(PRIORITY, type)) {
        throw new Error("Unsupported cosmic event type.");
    }

    if (
        notice.id === undefined ||
        notice.id === null ||
        !String(notice.id).trim()
    ) {
        throw new Error("Cosmic event requires a stable ID.");
    }

    const source = notice.source || {};
    const status = normalizeStatus(notice.status);

    const eventTimeUtc =
        normalizeDate(notice.eventTimeUtc);

    const suppliedPrediction =
        normalizeDate(notice.predictedArrivalUtc);

    // Only explicitly supplied gravitational-wave
    // early-warning predictions may have a countdown.
    const hasPrediction =
        type === "GRAVITATIONAL_WAVE" &&
        status === "EARLY_WARNING" &&
        suppliedPrediction !== null;

    let secondsToArrival = null;

    if (hasPrediction) {
        secondsToArrival = Math.max(
            0,
            Math.ceil(
                (
                    new Date(suppliedPrediction).getTime()
                    - Date.now()
                ) / 1000
            )
        );
    }

    const distanceMpc = notice.distanceMpc;
    const skyArea = notice.skyLocalizationDeg2;

    return {
        id: String(notice.id).trim(),

        type,
        priority: PRIORITY[type],
        status,

        title: String(
            notice.title || type.replace(/_/g, " ")
        ),

        description: String(notice.description || ""),

        source: {
            facility: String(source.facility || "Unknown"),
            network: source.network || null,
            noticeType: source.noticeType || null
        },

        eventTimeUtc,
		
		
		significant:
			typeof notice.significant === "boolean"
				? notice.significant
				: null,


        predictedArrivalUtc: hasPrediction
            ? suppliedPrediction
            : null,

        secondsToArrival,

        confidence: notice.confidence ?? null,

        distanceMpc:
            distanceMpc !== null &&
            distanceMpc !== undefined &&
            distanceMpc !== "" &&
            Number.isFinite(Number(distanceMpc))
                ? Number(distanceMpc)
                : null,

        skyLocalizationDeg2:
            skyArea !== null &&
            skyArea !== undefined &&
            skyArea !== "" &&
            Number.isFinite(Number(skyArea))
                ? Number(skyArea)
                : null
    };
}

// ------------------------------------------------------------
// Ingest or update one event
// ------------------------------------------------------------


function ingestCosmicNotice(notice) {
    const event = normalizeNotice(notice);

    const key = makeEventKey(
        event.id,
        event.source.facility
    );

    // An explicitly non-significant LVK update should not
    // remain in the eligible event registry.
    if (
        event.type === "GRAVITATIONAL_WAVE" &&
        event.significant === false
    ) {
        eventRegistry.delete(key);
        return getCosmicState();
    }

    const now = new Date().toISOString();
    const previous = eventRegistry.get(key);

    eventRegistry.set(key, {
        ...event,
        receivedAtUtc: now,
        firstReceivedAtUtc:
            previous?.firstReceivedAtUtc || now
    });

    return getCosmicState();
}


// ------------------------------------------------------------
// Retract one event without clearing unrelated events
// ------------------------------------------------------------

function retractCosmicEvent(id, sourceFacility) {
    if (id === undefined || id === null || !String(id).trim()) {
        throw new Error("Retraction requires an event ID.");
    }

    const normalizedId = String(id).trim();

    if (sourceFacility) {
        eventRegistry.delete(
            makeEventKey(normalizedId, sourceFacility)
        );
    } else {
        // Without a source, remove only if the ID is unique.
        const matches = [];

        for (const [key, event] of eventRegistry) {
            if (event.id === normalizedId) {
                matches.push(key);
            }
        }

        if (matches.length > 1) {
            throw new Error(
                "Event ID is ambiguous; specify its source facility."
            );
        }

        if (matches.length === 1) {
            eventRegistry.delete(matches[0]);
        }
    }

    return getCosmicState();
}

// ------------------------------------------------------------
// Calculate a fresh countdown for a returned event
// ------------------------------------------------------------

function presentEvent(storedEvent) {
    const event = { ...storedEvent };

    if (
        event.status === "EARLY_WARNING" &&
        event.type === "GRAVITATIONAL_WAVE" &&
        event.predictedArrivalUtc
    ) {
        event.secondsToArrival = Math.max(
            0,
            Math.ceil(
                (
                    new Date(event.predictedArrivalUtc).getTime()
                    - Date.now()
                ) / 1000
            )
        );

        // Predicted arrival time reached.
        // This is NOT confirmation of a detection.
        if (event.secondsToArrival === 0) {
            event.status = "ARRIVAL_DUE";
        }
    }

    return event;
}


function pruneExpiredCosmicEvents() {
    const now = Date.now();
    let removed = false;

    for (const [key, event] of eventRegistry) {
        const receivedAt = Date.parse(event.receivedAtUtc);

        if (
            Number.isFinite(receivedAt) &&
            now - receivedAt > EVENT_TTL_MS
        ) {
            eventRegistry.delete(key);
            removed = true;
        }
    }

    return removed;
}


// ------------------------------------------------------------
// Select and return the current state
// ------------------------------------------------------------

function getCosmicState() {
	pruneExpiredCosmicEvents();
	
    const events = Array.from(eventRegistry.values())
        .map(presentEvent)
	.sort((a, b) => {
		return (
			Date.parse(b.receivedAtUtc) -
			Date.parse(a.receivedAtUtc)
		);
	});

    return {
        ok: true,
        active: events.length > 0,

        // Backward-compatible single selected event.
        event: events[0] || null,

        // All currently registered events.
        events,

        count: events.length,

        receivedAtUtc: new Date().toISOString()
    };
}

// ------------------------------------------------------------
// Clear all events (development/testing only)
// ------------------------------------------------------------

function clearCosmicEvent() {
    eventRegistry.clear();
    return getCosmicState();
}

// ------------------------------------------------------------
// ES module exports
// ------------------------------------------------------------

export {
    PRIORITY,
    normalizeNotice,
    ingestCosmicNotice,
    retractCosmicEvent,
    getCosmicState,
    clearCosmicEvent,
	pruneExpiredCosmicEvents
};
