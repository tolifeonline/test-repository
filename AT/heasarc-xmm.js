
import { normalizeObservations } from './normalizer.js';
import { enrichXMMObservations } from './xmm-science.js';

const HEASARC_QUERY =
    'https://heasarc.gsfc.nasa.gov/xamin/query';

const SCAN_LIMIT = 300;
const CONCURRENCY = 2;
const BATCH_SIZE = 20;

const XMM_INSTRUMENTS = [
    ['PN', 'EPIC-pn'],
    ['MOS1', 'EPIC-MOS1'],
    ['MOS2', 'EPIC-MOS2'],
    ['RGS1', 'RGS1'],
    ['RGS2', 'RGS2'],
    ['OM', 'Optical Monitor']
];

function clean(value) {
    const text = String(value ?? '').trim();

    return !text || text.toLowerCase() === 'null'
        ? ''
        : text;
}

function parseDate(value) {
    if (!value) return null;

    const normalized = value.includes('T')
        ? value
        : value.replace(' ', 'T');

    const utcValue =
        /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
            ? normalized
            : `${normalized}Z`;

    const date = new Date(utcValue);

    return Number.isFinite(date.getTime())
        ? date.toISOString()
        : null;
}

function parseAlignedTable(text) {
    const lines = text.split(/\r?\n/);

    const headerIndex = lines.findIndex(line => {
        const columns = line.split('|')
            .map(value => value.trim().toLowerCase());

        return columns.includes('obsid') &&
               columns.includes('time');
    });

if (headerIndex < 0) {
    throw new Error(
        'XMM catalogue headers not found.\n' +
        'Response preview:\n' +
        text.slice(0, 4000)
    );
}
    const columns = lines[headerIndex]
        .split('|')
        .map(value => value.trim().toLowerCase());

    const records = [];

    for (const line of lines.slice(headerIndex + 1)) {
        if (!line.includes('|')) continue;

        const values = line.split('|')
            .map(value => value.trim());

        if (values.length !== columns.length) continue;

        records.push(Object.fromEntries(
            columns.map((column, index) => [
                column,
                values[index]
            ])
        ));
    }

    return records;
}

async function fetchText(url) {
    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`HEASARC HTTP ${response.status}`);
    }

    const text = await response.text();
	
    if (
        text.includes('Query Error') ||
        text.includes('Failure:')
    ) {
        throw new Error(`XAMIN query failed:\n${text.slice(0, 2000)}`);
    }

    return text;
}

function getInstruments(record) {
    return XMM_INSTRUMENTS
        .filter(([key]) => Number(record[`${key.toLowerCase()}_num`]) > 0)
        .map(([, label]) => label);
}

function mapXMMProposal(record) {
    const pi = [
        clean(record.pi_fname),
        clean(record.pi_lname)
    ].filter(Boolean).join(' ');

    return {
        id: clean(record.pno),
        title: '',
        principalInvestigator: pi,
        proposalType: '',
        scienceCategory: clean(record.subject_category),
        abstract: '',
        program: '',
        cycle: '',
        country: '',
        observationType: '',
        source: 'HEASARC XMMMASTER'
    };
}

/**
 * Fetch the XMM-Newton master catalogue.
 *
 * Only observations which are:
 * - 10-digit pointed observations
 * - archived
 * - publicly available
 * - present in the HEASARC archive
 * are considered.
 */
export async function getXMMCatalog() {
    const params = new URLSearchParams({
        table: 'xmmmaster',
        resultmax: String(SCAN_LIMIT),
        time: '2000-01-01..2027-01-01',
        fields: [
            'obsid',
            'name',
            'ra',
            'dec',
            'time',
            'end_time',
            'duration',
            'status',
            'data_in_heasarc',
            'public_date',
			'pps_flag',
			'pps_version',
            'distribution_date',
            'process_date',
            'process_status',
            'xmm_revolution',

            'pno',
            'pi_title',
            'pi_fname',
            'pi_lname',
            'subject_category',

            'pn_num',
            'pn_time',
            'pn_mode',

            'mos1_num',
            'mos1_time',
            'mos1_mode',

            'mos2_num',
            'mos2_time',
            'mos2_mode',

            'rgs1_num',
            'rgs1_time',
            'rgs1_mode',

            'rgs2_num',
            'rgs2_time',
            'rgs2_mode',

            'om_num',
            'om_time',
            'om_mode'
        ].join(','),
        format: 'aligned',
        messages: 'none'
    });

    const text = await fetchText(
        `${HEASARC_QUERY}?${params}`
    );

    const records = parseAlignedTable(text);

    const publicRecords = records.filter(record => {
        const obsId = clean(record.obsid);
        const publicDate = Date.parse(record.public_date);

        return (
            /^\d{10}$/.test(obsId) &&
            !obsId.startsWith('9') &&
            record.status?.toLowerCase() === 'archived' &&
            record.data_in_heasarc?.toUpperCase() === 'Y' &&
            Number.isFinite(publicDate) &&
            publicDate <= Date.now() &&
            Boolean(parseDate(record.time))
        );
    });

    publicRecords.sort((a, b) =>
        Date.parse(b.time) - Date.parse(a.time)
    );

    console.log(
        'XMM public HEASARC observations:',
        publicRecords.length
    );

    return publicRecords;
}


const ESA_AIO =
    'https://nxsa.esac.esa.int/nxsa-sl/servlet/data-action-aio';

const MAX_IMAGES_PER_OBSERVATION = 5;

const ESA_INSTRUMENTS = [
    { key: 'pn', code: 'PN', label: 'EPIC-pn' },
    { key: 'mos1', code: 'M1', label: 'EPIC-MOS1' },
    { key: 'mos2', code: 'M2', label: 'EPIC-MOS2' },
    { key: 'rgs1', code: 'R1', label: 'RGS1' },
    { key: 'rgs2', code: 'R2', label: 'RGS2' },
    { key: 'om', code: 'OM', label: 'Optical Monitor' }
];

function getActiveESAInstruments(record) {
    return ESA_INSTRUMENTS.filter(instrument =>
        Number(record[`${instrument.key}_num`]) > 0
    );
}

function getESAProductCandidates(record) {
    const active = getActiveESAInstruments(record);

    const candidates = [
        {
            name: '3COLIM',
            instrument: '',
            instrumentCode: '',
            instrumentLabel: 'EPIC',
            priority: 1
        },
        {
            name: 'OIMAGE',
            instrument: '',
            instrumentCode: '',
            instrumentLabel: 'EPIC',
            priority: 2
        }
    ];

    for (const instrument of active) {
        candidates.push({
            name: 'IMAGE_',
            instrument: instrument.code,
            instrumentCode: instrument.code,
            instrumentLabel: instrument.label,
            priority: 3
        });
    }

    for (const instrument of active) {
        candidates.push({
            name: 'ORDIMG',
            instrument: instrument.code,
            instrumentCode: instrument.code,
            instrumentLabel: instrument.label,
            priority: 4
        });
    }

    candidates.push({
        name: 'SSCLG',
        instrument: '',
        instrumentCode: '',
        instrumentLabel: 'Observation summary',
        priority: 5
    });

    return candidates;
}

function getESAProductURL(obsId, candidate) {
    const params = new URLSearchParams({
        obsno: obsId,
        level: 'PPS',
        extension: 'PNG'
    });

    if (candidate.instrument) {
        params.set('instname', candidate.instrument);
    }

    params.set('name', candidate.name);

    return `${ESA_AIO}?${params.toString()}`;
}

function getResponseFilename(response, obsId, candidate) {
    const disposition =
        response.headers.get('content-disposition') || '';

    const encoded = disposition.match(
        /filename\*=UTF-8''([^;]+)/i
    );

    const ordinary = disposition.match(
        /filename="?([^";]+)"?/i
    );

    if (encoded?.[1]) {
        try {
            return decodeURIComponent(encoded[1]);
        } catch {
            // Fall through to ordinary filename handling.
        }
    }

    if (ordinary?.[1]) {
        return ordinary[1].trim();
    }

    // ESA does not always provide Content-Disposition.
    // This is an explicit generated name, not an asserted
    // original PPS archive filename.
    const instrument = candidate.instrumentCode || 'ALL';

    return `${obsId}_${instrument}_${candidate.name}.PNG`;
}

function isValidPNG(bytes) {
    const signature = [
        137, 80, 78, 71, 13, 10, 26, 10
    ];

    return (
        bytes.length >= 8 &&
        signature.every((value, index) =>
            bytes[index] === value
        )
    );
}

async function fetchESAImage(obsId, candidate) {
    const url = getESAProductURL(obsId, candidate);

    const response = await fetch(url, {
        headers: {
            Accept: 'image/png'
        },
        signal: AbortSignal.timeout(60000)
    });

    if (response.status === 404) {
        const message = await response.text();

        if (/no results found/i.test(message)) {
            return {
                available: false,
                reason: 'not-found'
            };
        }

        throw new Error(
            `ESA HTTP 404 for ${candidate.name}: ${message.slice(0, 300)}`
        );
    }

    if (!response.ok) {
        throw new Error(
            `ESA HTTP ${response.status} for ${candidate.name}`
        );
    }

    const contentType =
        response.headers.get('content-type') || '';

    if (!contentType.toLowerCase().includes('image/png')) {
        throw new Error(
            `Unexpected ESA content type for ${candidate.name}: ${contentType}`
        );
    }

    const bytes = new Uint8Array(
        await response.arrayBuffer()
    );

    if (!isValidPNG(bytes)) {
        throw new Error(
            `Invalid PNG signature for ${candidate.name}`
        );
    }

    const filename = getResponseFilename(
        response,
        obsId,
        candidate
    );

    return {
        available: true,
        media: {
            id: `XMM-${obsId}-${candidate.instrumentCode || 'ALL'}-${candidate.name}`,
            filename,
            type: 'image',
            instrument: candidate.instrumentLabel,
            product: candidate.name,
            instrumentCode: candidate.instrumentCode,
            imageUrl: url,
            productUrl: url,
            source: 'ESA XMM-Newton PPS',
            priority: candidate.priority,
            size: bytes.length
        }
    };
}

/**
 * Retrieve available PPS PNG products from ESA.
 *
 * Each product is requested independently. Missing products
 * are normal and do not invalidate the observation.
 */
export async function getXMMProductListing(record) {
    const obsId = clean(record.obsid);

    if (!/^\d{10}$/.test(obsId) || obsId.startsWith('9')) {
        throw new Error(`Invalid pointed XMM ObsID: ${obsId}`);
    }

    const candidates = getESAProductCandidates(record);

    const products = [];
    const errors = [];

    for (const candidate of candidates) {
        if (products.length >= MAX_IMAGES_PER_OBSERVATION) {
            break;
        }

        try {
            const result = await fetchESAImage(
                obsId,
                candidate
            );

            if (result.available) {
                products.push(result.media);

                console.log(
                    `XMM ${obsId}: retrieved ${candidate.name}`,
                    candidate.instrument || 'ALL',
                    result.media.size,
                    'bytes'
                );
            } else {
                console.log(
                    `XMM ${obsId}: ${candidate.name}`,
                    candidate.instrument || 'ALL',
                    'not available'
                );
            }

        } catch (error) {
            errors.push({
                product: candidate.name,
                instrument: candidate.instrument,
                message: error.message
            });

            console.error(
                `XMM ${obsId}: ESA retrieval error`,
                candidate.name,
                candidate.instrument || 'ALL',
                error.message
            );
        }
    }

    if (!products.length && errors.length) {
        throw new Error(
            `ESA retrieval failed for ${obsId}: ` +
            errors.map(item => item.message).join('; ')
        );
    }

    return {
        obsId,
        products,
        errors
    };
}

/**
 * Convert verified ESA PPS products into gallery media.
 */
export function mapXMMMedia(productListing) {
    const products = productListing.products || [];

    const media = products
        .filter(product =>
            product.type === 'image' &&
            product.imageUrl &&
            product.filename
        )
        .sort((a, b) => a.priority - b.priority)
        .slice(0, MAX_IMAGES_PER_OBSERVATION);

    return {
        media,
        fitsFiles: [],
        allProducts: products
    };
}



async function mapWithConcurrency(items, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;

    async function runWorker() {
        while (true) {
            const index = nextIndex++;

            if (index >= items.length) return;

            results[index] = await worker(items[index]);
        }
    }

    await Promise.all(
        Array.from(
            { length: Math.min(CONCURRENCY, items.length) },
            () => runWorker()
        )
    );

    return results;
}

async function mapXMMObservation(record) {
    const obsId = clean(record.obsid);

    try {
        const listing = await getXMMProductListing(record);
        const products = mapXMMMedia(listing);

        // An observation without an accessible image preview
        // cannot be used as a gallery card.

if (!products.media.length) {
    console.log(
        `XMM ${obsId}: no image previews found`,
        listing.products?.length || 0,
        'ESA PPS products retrieved'
    );

    return null;
}


        const date = parseDate(record.time);

        if (!date) return null;

        const target = clean(record.name) || 'Unknown target';
        const instruments = getInstruments(record);

        const primaryMedia = products.media[0];
        const proposal = mapXMMProposal(record);



        return {
            observationId: `XMM-${obsId}`,
            mission: 'XMM-Newton',
            target,
            observationDate: date,

            instrument: instruments.length
                ? instruments.join(' / ')
                : primaryMedia.instrument,

            title: `XMM-Newton observation: ${target}`,

            imageUrl: primaryMedia.imageUrl,
            imageType: 'image',

			productUrl: primaryMedia.productUrl,
			media: products.media,

			fitsUrl: '',
			fitsFilename: '',

			archive: 'ESA XSA',

            description: {
                summary:
                    `XMM-Newton observation of ${target}.`,

				imageExplanation:
					'This gallery contains available XMM-Newton Pipeline Processing System (PPS) preview products retrieved from the European Space Agency XMM-Newton Science Archive. Products may include EPIC composite images, instrument-specific images, RGS images and observation summaries. Availability varies between observations.',
                scientificContext:
                    'XMM-Newton combines X-ray imaging and spectroscopy with optical and ultraviolet observations from its Optical Monitor. The Pipeline Processing System produces calibrated observation products, including EPIC sky images, exposure maps, source lists, event data and spectra.',

                proposal,

                science: {
                    objectClass: clean(record.subject_category),
                    objectClassCode: '',
                    researchObjective: '',
                    astrophysicalContext:
                        'X-ray astronomy using the XMM-Newton observatory.',
                    notableFeatures: ''
                },

                catalogue: {
                    rightAscension: clean(record.ra),
                    declination: clean(record.dec),
                    observationType: '',
                    observationMode: '',
                    duration: clean(record.duration),
                    revolution: clean(record.xmm_revolution),
                    processingDate: clean(record.process_date),
                    publicDate: clean(record.public_date),
                    distributionDate: clean(record.distribution_date),
                    processStatus: clean(record.process_status),
                    pnExposure: clean(record.pn_time),
                    mos1Exposure: clean(record.mos1_time),
                    mos2Exposure: clean(record.mos2_time),
                    rgs1Exposure: clean(record.rgs1_time),
                    rgs2Exposure: clean(record.rgs2_time),
                    omExposure: clean(record.om_time)
                }
            }
        };

    } catch (error) {
        console.error(
            `XMM product lookup failed for ${obsId}:`,
            error.message
        );

        return null;
    }
}

export async function getXMMObservations(limit = 20) {
    const catalog = await getXMMCatalog();

    const observations = [];

    for (
        let i = 0;
        i < catalog.length && observations.length < limit;
        i += BATCH_SIZE
    ) {
        const batch = await mapWithConcurrency(
            catalog.slice(i, i + BATCH_SIZE),
            mapXMMObservation
        );

        observations.push(...batch.filter(Boolean));
    }

const normalized = normalizeObservations(observations);

console.log(
    'XMM observations with gallery images:',
    normalized.length,
    'from',
    catalog.length,
    'catalogue records'
);

// ESA proposal and publication enrichment.
// Failures are handled internally and do not invalidate
// the existing observation or image records.
await enrichXMMObservations(normalized);

console.log(
    'XMM scientific enrichment completed'
);

return normalized.slice(0, limit);
}
