import 'dotenv/config';
import { Kafka } from 'gcn-kafka'

if (!process.env.GCN_CLIENT_ID ||
    !process.env.GCN_CLIENT_SECRET) {
    throw new Error(
        "Set GCN_CLIENT_ID and GCN_CLIENT_SECRET before starting."
    );
}

// Create a client.
// Warning: don't share the client secret with others.
const kafka = new Kafka({
  client_id: process.env.GCN_CLIENT_ID,
  client_secret: process.env.GCN_CLIENT_SECRET,
});

// Subscribe to topics and receive alerts
const consumer = kafka.consumer()
await consumer.connect()
try {
  await consumer.subscribe({
    topics: [
        'gcn.heartbeat',
        'gcn.notices.icecube.lvk_nu_track_search',
        'gcn.notices.icecube.gold_bronze_track_alerts',
        'igwn.gwalert',
        'gcn.notices.superk.sn_alert',
        'gcn.notices.swift.bat.guano',
    ],
  })
} catch (error) {
  if (error.type === 'TOPIC_AUTHORIZATION_FAILED')
  {
    console.warn('Not all subscribed topics are available')
  } else {
    throw error
  }
}


async function forwardLvkNotice(raw) {
    const token = process.env.COSMIC_INGEST_TOKEN;
    const endpoint =
        process.env.COSMIC_INGEST_URL ||
        "http://localhost:3000/api/cosmic/ingest";

    if (!token) {
        throw new Error(
            "COSMIC_INGEST_TOKEN is not configured."
        );
    }

    const id = String(raw.superevent_id || "").trim();

    if (!id) {
        console.warn("Ignoring LVK notice without superevent_id.");
        return;
    }

    const alertType =
        String(raw.alert_type || "").trim().toUpperCase();

    // A retraction removes the existing event.
    if (alertType.includes("RETRACTION")) {
        await postCosmic({
            action: "RETRACT",
            id,
            sourceFacility: "LVK"
        });
        return;
    }

    // Do not publish events explicitly marked insignificant.
    if (raw.event?.significant === false) {
        console.log("Ignoring insignificant LVK event:", id);
        return;
    }

    const notice = {
        id,
        type: "GRAVITATIONAL_WAVE",
        status: alertType || "INITIAL",
        title: `LVK gravitational-wave alert ${id}`,
        description: [
            raw.event?.group,
            raw.event?.pipeline,
            raw.event?.classification
                ? JSON.stringify(raw.event.classification)
                : null
        ].filter(Boolean).join(" · "),
        source: {
            facility: "LVK",
            network: "IGWN",
            noticeType: alertType || null
        },
        eventTimeUtc:
            raw.event?.time || raw.time_created || null
    };

    await postCosmic({
        action: "INGEST",
        notice
    });

    console.log("Forwarded LVK notice:", id);
    
    async function postCosmic(payload) {
        const response = await fetch(endpoint, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${token}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
        });

        const result = await response.json();

        if (!response.ok || !result.ok) {
            throw new Error(
                `Cosmic ingestion failed (${response.status}): ` +
                (result.error || "Unknown error")
            );
        }

        return result;
    }
}



function normalizeLvkNotice(notice) {
    if (!notice || typeof notice !== "object") {
        throw new Error("Invalid LVK notice");
    }

    const id = notice.superevent_id;
    if (!id) {
        throw new Error("LVK notice has no superevent_id");
    }

    const alertType = String(notice.alert_type || "").toUpperCase();

    // Retractions must remove an existing event rather
    // than register a new event.
    if (alertType === "RETRACTION") {
        return {
            action: "RETRACT",
            id: String(id),
            sourceFacility: "LVK"
        };
    }

    const event = notice.event || {};
    const classification = event.classification || {};

    const mostLikelyClass = Object.entries(classification)
    .filter(([name, probability]) =>
        name !== "Terrestrial" &&
        typeof probability === "number" &&
        Number.isFinite(probability) &&
        probability > 0
    )
    .sort((a, b) => b[1] - a[1])[0] || null;

    const instruments = Array.isArray(event.instruments)
        ? event.instruments.join(", ")
        : "";

    const description = [
        `Alert: ${alertType || "UNKNOWN"}`,
        `Search group: ${event.group || "Unknown"}`,
        `Pipeline: ${event.pipeline || "Unknown"}`,
        `Instruments: ${instruments || "Unknown"}`,
        `Significant: ${event.significant === true
        ? "Yes"
        : event.significant === false
            ? "No"
            : "Unknown"}`,
        `False-alarm rate (per second): ${event.far ?? "Unknown"}`,
        mostLikelyClass
            ? `Leading classification: ${mostLikelyClass[0]} (${(mostLikelyClass[1] * 100).toFixed(4)}%)`
            : "Classification: Unknown"
    ].join("\n");

    return {
        action: "INGEST",
        notice: {
            id: String(id),
            type: "GRAVITATIONAL_WAVE",
            status: alertType || "DETECTED",
            title: mostLikelyClass
                ? `Gravitational-wave candidate — ${mostLikelyClass[0]}`
                : "Gravitational-wave candidate",
            description,
            source: {
                facility: "LVK",
                network: instruments || null,
                noticeType: alertType || null
            },
            eventTimeUtc: event.time || null,
			significant:
				typeof event.significant === "boolean"
					? event.significant
					: null,
            predictedArrivalUtc: null,
            confidence: classification,
            distanceMpc: null,
            skyLocalizationDeg2: null
        },
        url: notice.urls?.gracedb || null
    };
}



function normalizeIceCubeLvkSearch(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("Invalid IceCube LVK search notice.");
    }

    const id = String(raw.ref_ID || "").trim();

    if (!id) {
        throw new Error(
            "IceCube LVK search notice has no ref_ID."
        );
    }

    const alertType =
        String(raw.alert_type || "INITIAL").trim().toUpperCase();

    if (alertType.includes("RETRACTION")) {
        return {
            action: "RETRACT",
            id,
            sourceFacility: "IceCube"
        };
    }

    const genericP = raw.pval_generic;
    const bayesianP = raw.pval_bayesian;
    const coincidentEvents = Array.isArray(raw.coincident_events)
        ? raw.coincident_events
        : [];

    const direction = raw.most_probable_direction || null;

    const description = [
        "IceCube neutrino search coincident with an LVK alert",
        `Related LVK event: ${id}`,
        `LVK alert reference: ${
            typeof raw.reference === "object"
                ? JSON.stringify(raw.reference)
                : raw.reference || "Unknown"
        }`,
        `Search p-value (generic): ${genericP ?? "Not available"}`,
        `Search p-value (Bayesian): ${bayesianP ?? "Not available"}`,
        `Coincident neutrino events: ${
            raw.n_events_coincident ?? coincidentEvents.length
        }`,
        direction
            ? `Most probable direction: RA ${direction.ra ?? "?"}°, Dec ${direction.dec ?? "?"}°`
            : null,
        `Observation window: ${
            raw.observation_start || "?"
        } to ${raw.observation_stop || "?"}`,
        coincidentEvents.length
            ? `Coincident event details: ${JSON.stringify(coincidentEvents)}`
            : null
    ].filter(Boolean).join("\n");

    return {
        action: "INGEST",
        notice: {
            id,
            type: "NEUTRINO_ALERT",
            status: alertType,
            title: `IceCube neutrino search — LVK event ${id}`,
            description,
            source: {
                facility: "IceCube",
                network: "IceCube/LVK",
                noticeType: raw.type || "IceCube LVK Alert Nu Track Search"
            },
            eventTimeUtc: raw.trigger_time || null,
            confidence: {
                pval_generic: genericP ?? null,
                pval_bayesian: bayesianP ?? null,
                n_events_coincident:
                    raw.n_events_coincident ?? null
            },
            skyLocalizationDeg2: null
        }
    };
}




async function sendCosmicNotice(endpoint, token, payload) {
    const response = await fetch(endpoint, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
    });

    const result = await response.json();

    if (!response.ok || !result.ok) {
        throw new Error(
            `HTTP ${response.status}: ` +
            (result.error || "Cosmic ingestion failed.")
        );
    }

    return result;
}



await consumer.run({
  eachMessage: async ({ topic, partition, message }) => {
    const value = message.value?.toString();

    if (!value) return;

    let notice;

    try {
      notice = JSON.parse(value);
    } catch {
      console.warn(`Non-JSON notice on ${topic}`);
      return;
    }

    // Heartbeat confirms connectivity, not a cosmic event.
    if (topic === "gcn.heartbeat") {
      console.log(
        `GCN heartbeat OK: ${notice.alert_datetime}`
      );
      return;
    }
	
	

    
    if (topic === "igwn.gwalert") {
        try {
            const normalized = normalizeLvkNotice(notice);

            console.log("\n--- NORMALIZED LVK NOTICE ---");
            console.log(JSON.stringify(normalized, null, 2));

            const token = process.env.COSMIC_INGEST_TOKEN;
            const endpoint =
                process.env.COSMIC_INGEST_URL ||
                "http://localhost:3000/api/cosmic/ingest";

            if (!token) {
                throw new Error(
                    "COSMIC_INGEST_TOKEN is not configured."
                );
            }

            if (normalized.action === "RETRACT") {
                await sendCosmicNotice(endpoint, token, {
                    action: "RETRACT",
                    id: normalized.id,
                    sourceFacility: normalized.sourceFacility
                });

                console.log(
                    `LVK event retracted: ${normalized.id}`
                );

            } else if (normalized.action === "INGEST") {
                await sendCosmicNotice(endpoint, token, {
                    action: "INGEST",
                    notice: normalized.notice
                });

                console.log(
                    `LVK event forwarded: ${normalized.notice.id}`
                );

            } else {
                throw new Error(
                    `Unsupported LVK action: ${normalized.action}`
                );
            }

        } catch (error) {
            console.error(
                "LVK adapter/ingestion error:",
                error.message
            );
        }

        return;
    }

	
	
    if (
        topic ===
        "gcn.notices.icecube.lvk_nu_track_search"
    ) {
        try {
            const normalized =
                normalizeIceCubeLvkSearch(notice);

            console.log(
                "\n--- NORMALIZED ICECUBE LVK SEARCH ---"
            );
            console.log(
                JSON.stringify(normalized, null, 2)
            );

            const token = process.env.COSMIC_INGEST_TOKEN;
            const endpoint =
                process.env.COSMIC_INGEST_URL ||
                "http://localhost:3000/api/cosmic/ingest";

            if (!token) {
                throw new Error(
                    "COSMIC_INGEST_TOKEN is not configured."
                );
            }

            if (normalized.action === "RETRACT") {
                await sendCosmicNotice(endpoint, token, {
                    action: "RETRACT",
                    id: normalized.id,
                    sourceFacility: normalized.sourceFacility
                });

                console.log(
                    `IceCube event retracted: ${normalized.id}`
                );
            } else {
                await sendCosmicNotice(endpoint, token, {
                    action: "INGEST",
                    notice: normalized.notice
                });

                console.log(
                    `IceCube search forwarded: ${normalized.notice.id}`
                );
            }
        } catch (error) {
            console.error(
                "IceCube LVK adapter/ingestion error:",
                error.message
            );
        }

        return;
    }



    console.log("\n--- GCN ALERT NOTICE ---");
    console.log(`topic=${topic}`);
    console.log(`partition=${partition}`);
    console.log(`offset=${message.offset}`);
    console.log(JSON.stringify(notice, null, 2));

    // Do not ingest into cosmic.js until the topic's
    // actual notice schema has been identified.
  },
});