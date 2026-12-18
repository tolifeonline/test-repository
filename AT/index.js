
import { getMastObservations } from './mast.js';
import { getSwiftObservations } from './heasarc-swift.js';
import { normalizeObservations } from './normalizer.js';
import { enrichHstObservations } from './hst-proposals.js';

export const OBSERVATIONS_KEY = 'observations:latest';
export const TESS_KEY = 'observations:tess:latest';
export const CHANDRA_KEY = 'observations:chandra:latest';
export const NUSTAR_KEY = 'observations:nustar:latest';
export const XMM_KEY = 'observations:xmm:latest';
export const IXPE_KEY = 'observations:ixpe:latest';

// FERMI ADDITION: Dedicated KV manifest populated by the Fermi publisher.
export const FERMI_KEY = 'observations:fermi:latest';
// CALET ADDITION: Dedicated KV manifest populated by the CALET publisher.
export const CALET_KEY = 'observations:calet:latest';

export async function refreshObservations(env) {
    const previous = await env.OBSERVATION_DATA.get(
        OBSERVATIONS_KEY,
        'json'
    );

    const [
        mastResult,
        swiftResult,
        tessResult,
        chandraResult,
        nustarResult,
        xmmResult,
        ixpeResult,
        // FERMI ADDITION: Read the separately published Fermi manifest.
        fermiResult,
		caletResult
    ] = await Promise.allSettled([
        getMastObservations('HST'),
        getSwiftObservations(20),
        env.OBSERVATION_DATA.get(TESS_KEY, 'json'),
        env.OBSERVATION_DATA.get(CHANDRA_KEY, 'json'),
        env.OBSERVATION_DATA.get(NUSTAR_KEY, 'json'),
        env.OBSERVATION_DATA.get(XMM_KEY, 'json'),
        env.OBSERVATION_DATA.get(IXPE_KEY, 'json'),
        // FERMI ADDITION: Fermi is published independently of this refresh.
        env.OBSERVATION_DATA.get(FERMI_KEY, 'json'),
		env.OBSERVATION_DATA.get(CALET_KEY, 'json')
    ]);

    const mastOk = mastResult.status === 'fulfilled';
    const swiftOk = swiftResult.status === 'fulfilled';

    const tessOk =
        tessResult.status === 'fulfilled' &&
        Array.isArray(tessResult.value?.observations) &&
        tessResult.value.observations.length > 0;

    const chandraOk =
        chandraResult.status === 'fulfilled' &&
        Array.isArray(chandraResult.value) &&
        chandraResult.value.length > 0;

    const nustarOk =
        nustarResult.status === 'fulfilled' &&
        Array.isArray(nustarResult.value?.observations) &&
        nustarResult.value.observations.length > 0;

    const xmmOk =
        xmmResult.status === 'fulfilled' &&
        Array.isArray(xmmResult.value?.observations) &&
        xmmResult.value.observations.length > 0;

    const ixpeOk =
        ixpeResult.status === 'fulfilled' &&
        Array.isArray(ixpeResult.value?.observations) &&
        ixpeResult.value.observations.length > 0;

    // FERMI ADDITION: Validate the independently published manifest.
    const fermiOk =
        fermiResult.status === 'fulfilled' &&
        Array.isArray(fermiResult.value?.observations) &&
        fermiResult.value.observations.length > 0;
	const caletOk =
    caletResult.status === 'fulfilled' &&
    Array.isArray(caletResult.value?.observations) &&
    caletResult.value.observations.length > 0;

    if (
        !mastOk &&
        !swiftOk &&
        !tessOk &&
        !chandraOk &&
        !nustarOk &&
        !xmmOk &&
        !ixpeOk &&
        // FERMI ADDITION: Include Fermi in the all-sources check.
        !fermiOk &&
		!caletOk
    ) {
        throw new Error('All observation sources are unavailable');
    }

    const previousObservations = previous?.observations || [];

    // Retain the last successful records for each source
    // independently if its current request fails.

    const mast = mastOk
        ? mastResult.value
        : previousObservations.filter(
            item => item.archive === 'MAST'
        );

    const enrichedMast = mastOk
        ? await enrichHstObservations(mast, env)
        : mast;

    const swift = swiftOk
        ? swiftResult.value
        : previousObservations.filter(
            item => item.mission === 'Swift'
        );

    const tess = tessOk
        ? tessResult.value.observations
        : previousObservations.filter(
            item => item.mission === 'TESS'
        );

    const chandra = chandraOk
        ? chandraResult.value
        : previousObservations.filter(
            item => item.mission === 'Chandra'
        );

    const nustar = nustarOk
        ? nustarResult.value.observations
        : previousObservations.filter(
            item => item.mission === 'NuSTAR'
        );

    const xmm = xmmOk
        ? xmmResult.value.observations
        : previousObservations.filter(
            item => item.mission === 'XMM-Newton'
        );

    const ixpe = ixpeOk
        ? ixpeResult.value.observations
        : previousObservations.filter(
            item => item.mission === 'IXPE'
        );

    // FERMI ADDITION: Use the Fermi manifest or retain its last
    // successfully merged records if the Fermi KV read is unavailable.
    const fermi = fermiOk
        ? fermiResult.value.observations
        : previousObservations.filter(
            item => item.mission === 'Fermi'
        );
	const calet = caletOk
		? caletResult.value.observations
		: previousObservations.filter(
			item => item.mission === 'CALET'
		);

    const observations = normalizeObservations([
        ...enrichedMast,
        ...swift,
        ...tess,
        ...chandra,
        ...nustar,
        ...xmm,
        ...ixpe,
        // FERMI ADDITION: Merge Fermi records into the gallery manifest.
        ...fermi,
		// CALET ADDITION: Merge CALET CGBM ground-trigger records.
        ...calet
    ]);

    const result = {
        ok: true,
        updatedAtUtc: new Date().toISOString(),
        count: observations.length,
        sources: {
            HST: {
                ok: mastOk,
                error: mastOk ? null :
                    mastResult.reason?.message || 'MAST unavailable'
            },
            Swift: {
                ok: swiftOk,
                error: swiftOk ? null :
                    swiftResult.reason?.message || 'HEASARC unavailable'
            },
            TESS: {
                ok: tessOk,
                error: tessOk ? null :
                    'TESS KV data unavailable; retaining previous records'
            },
            Chandra: {
                ok: chandraOk,
                error: chandraOk ? null :
                    'Chandra KV data unavailable; retaining previous records'
            },
            NuSTAR: {
                ok: nustarOk,
                error: nustarOk ? null :
                    'NuSTAR KV data unavailable; retaining previous records'
            },
            'XMM-Newton': {
                ok: xmmOk,
                error: xmmOk ? null :
                    'XMM KV data unavailable; retaining previous records'
            },
            IXPE: {
                ok: ixpeOk,
                error: ixpeOk ? null :
                    'IXPE KV data unavailable; retaining previous records'
            },
            // FERMI ADDITION: Report Fermi manifest availability separately.
            Fermi: {
                ok: fermiOk,
                error: fermiOk ? null :
                    'Fermi KV data unavailable; retaining previous records'
            },
			CALET: {
				ok: caletOk,
				error: caletOk ? null :
					'CALET KV data unavailable; retaining previous records'
			}
        },
        observations
    };

    await env.OBSERVATION_DATA.put(
        OBSERVATIONS_KEY,
        JSON.stringify(result)
    );

    console.log(
        'OBSERVATIONS: Refresh completed',
        result.count,
        'records'
    );

    return result;
}
