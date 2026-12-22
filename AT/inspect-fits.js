
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { chooseRepresentative } from './validate-media.js';

const DEFAULT_INPUT = 'output/discovery-resolved.json';
const DEFAULT_OUTPUT = 'output/fits-inspection.json';

const DEFAULT_RANGE_BYTES = 256 * 1024;
const DEFAULT_MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_HDUS = 8;

const FITS_BLOCK_SIZE = 2880;
const FITS_CARD_SIZE = 80;

function parseArgs(argv) {
  const options = {
    input: DEFAULT_INPUT,
    output: DEFAULT_OUTPUT,
    rangeBytes: DEFAULT_RANGE_BYTES,
    maxDecompressedBytes: DEFAULT_MAX_DECOMPRESSED_BYTES,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxHdus: DEFAULT_MAX_HDUS,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];

    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument: ${arg}`);
    }

    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`);
    }

    switch (arg) {
      case '--input':
        options.input = value;
        break;
      case '--output':
        options.output = value;
        break;
      case '--range-bytes':
        options.rangeBytes = Number(value);
        break;
      case '--max-decompressed-bytes':
        options.maxDecompressedBytes = Number(value);
        break;
      case '--timeout-ms':
        options.timeoutMs = Number(value);
        break;
      case '--max-hdus':
        options.maxHdus = Number(value);
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }

    i += 1;
  }

  if (!Number.isInteger(options.rangeBytes)
      || options.rangeBytes < FITS_BLOCK_SIZE
      || options.rangeBytes > 2 * 1024 * 1024) {
    throw new Error('--range-bytes must be between 2880 and 2097152');
  }

  if (!Number.isInteger(options.maxDecompressedBytes)
      || options.maxDecompressedBytes < FITS_BLOCK_SIZE
      || options.maxDecompressedBytes > 16 * 1024 * 1024) {
    throw new Error(
      '--max-decompressed-bytes must be between 2880 and 16777216',
    );
  }

  if (!Number.isInteger(options.timeoutMs)
      || options.timeoutMs < 1000
      || options.timeoutMs > 120_000) {
    throw new Error('--timeout-ms must be between 1000 and 120000');
  }

  if (!Number.isInteger(options.maxHdus)
      || options.maxHdus < 1
      || options.maxHdus > 32) {
    throw new Error('--max-hdus must be between 1 and 32');
  }

  return options;
}

function parseCardValue(raw) {
  const value = raw.trim();

  if (!value) return '';

  if (value.startsWith("'")) {
    let result = '';

    for (let i = 1; i < value.length; i += 1) {
      if (value[i] === "'") {
        if (value[i + 1] === "'") {
          result += "'";
          i += 1;
          continue;
        }

        break;
      }

      result += value[i];
    }

    return result.trim();
  }

  const withoutComment = value.split('/')[0].trim();

  if (withoutComment === 'T') return true;
  if (withoutComment === 'F') return false;

  const number = Number(withoutComment);

  if (withoutComment !== '' && Number.isFinite(number)) {
    return number;
  }

  return withoutComment;
}

function readHeaderCards(buffer, offset) {
  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('FITS input must be a Buffer');
  }

  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error('Invalid FITS header offset');
  }

  if (offset % FITS_BLOCK_SIZE !== 0) {
    throw new Error(`HDU offset ${offset} is not 2880-byte aligned`);
  }

  if (buffer.length < offset + FITS_BLOCK_SIZE) {
    return {
      complete: false,
      reason: 'insufficient_bytes_for_header_block',
    };
  }

  const values = {};
  let endFound = false;
  let headerBytes = 0;

  for (
    let blockOffset = offset;
    blockOffset + FITS_BLOCK_SIZE <= buffer.length;
    blockOffset += FITS_BLOCK_SIZE
  ) {
    for (
      let cardOffset = blockOffset;
      cardOffset < blockOffset + FITS_BLOCK_SIZE;
      cardOffset += FITS_CARD_SIZE
    ) {
      const card = buffer
        .subarray(cardOffset, cardOffset + FITS_CARD_SIZE)
        .toString('ascii');

      const keyword = card.slice(0, 8).trim();

      if (keyword === 'END') {
        endFound = true;
        headerBytes = blockOffset + FITS_BLOCK_SIZE - offset;
        break;
      }

      if (!keyword || keyword === 'COMMENT' || keyword === 'HISTORY') {
        continue;
      }

      if (card.slice(8, 10) !== '= ') {
        continue;
      }

      values[keyword] = parseCardValue(card.slice(10));
    }

    if (endFound) break;
  }

  if (!endFound) {
    return {
      complete: false,
      reason: 'fits_end_card_not_found_within_available_bytes',
    };
  }

  return {
    complete: true,
    values,
    headerBytes,
  };
}

function calculateDataBytes(header) {
  const bitpix = Number(header.BITPIX);
  const naxis = Number(header.NAXIS);

  if (!Number.isInteger(bitpix) || bitpix === 0) {
    throw new Error('Invalid or missing BITPIX');
  }

  if (!Number.isInteger(naxis) || naxis < 0 || naxis > 999) {
    throw new Error('Invalid or missing NAXIS');
  }

  let elementCount = 1;

  for (let axis = 1; axis <= naxis; axis += 1) {
    const dimension = Number(header[`NAXIS${axis}`]);

    if (!Number.isSafeInteger(dimension) || dimension < 0) {
      throw new Error(`Invalid NAXIS${axis}`);
    }

    elementCount *= dimension;

    if (!Number.isSafeInteger(elementCount)) {
      throw new Error('FITS data dimensions exceed safe integer range');
    }
  }

  if (naxis === 0) {
    elementCount = 0;
  }

  const pcount = Number(header.PCOUNT ?? 0);
  const gcount = Number(header.GCOUNT ?? 1);

  if (!Number.isSafeInteger(pcount) || pcount < 0) {
    throw new Error('Invalid PCOUNT');
  }

  if (!Number.isSafeInteger(gcount) || gcount < 1) {
    throw new Error('Invalid GCOUNT');
  }

  const bytesPerElement = Math.abs(bitpix) / 8;

  if (!Number.isInteger(bytesPerElement)) {
    throw new Error('Unsupported BITPIX width');
  }

  const xtension = String(header.XTENSION ?? '')
    .trim()
    .toUpperCase();

  let dataBytes;

  if (xtension === 'BINTABLE' || xtension === 'TABLE') {
    const rowBytes = Number(header.NAXIS1);
    const rowCount = Number(header.NAXIS2);

    if (!Number.isSafeInteger(rowBytes) || rowBytes < 0
        || !Number.isSafeInteger(rowCount) || rowCount < 0) {
      throw new Error('Invalid binary table dimensions');
    }

    dataBytes = (rowBytes * rowCount + pcount) * gcount;
  } else {
    dataBytes = (elementCount * bytesPerElement + pcount) * gcount;
  }

  if (!Number.isSafeInteger(dataBytes) || dataBytes < 0) {
    throw new Error('Calculated FITS data size is invalid');
  }

  return dataBytes;
}

function roundUpToBlock(bytes) {
  if (bytes === 0) return 0;
  return Math.ceil(bytes / FITS_BLOCK_SIZE) * FITS_BLOCK_SIZE;
}

function getHduClassification(header) {
  const extension = String(header.XTENSION ?? 'PRIMARY')
    .trim()
    .toUpperCase();

  const naxis = Number(header.NAXIS ?? 0);

  const isImage =
    (extension === 'PRIMARY' || extension === 'IMAGE')
    && naxis >= 2;

  const isBinaryTable = extension === 'BINTABLE';
  const isAsciiTable = extension === 'TABLE';

  const pixelType = String(header.PIXTYPE ?? '').toUpperCase();
  const ordering = String(header.ORDERING ?? '').toUpperCase();
  const extname = String(header.EXTNAME ?? '').toUpperCase();

  const healpix =
    pixelType === 'HEALPIX'
    || ordering.includes('RING')
    || ordering.includes('NEST')
    || extname.includes('HEALPIX')
    || extname.includes('SKYMAP');

  return {
    extensionType: extension,
    imageCandidate: isImage,
    binaryTableCandidate: isBinaryTable,
    asciiTableCandidate: isAsciiTable,
    healpixCandidate: healpix,
  };
}


function summarizeHdu(index, offset, parsed) {
  const header = parsed.values;
  const dataBytes = calculateDataBytes(header);
  const paddedDataBytes = roundUpToBlock(dataBytes);
  const classification = getHduClassification(header);

  const axes = [];

  for (let axis = 1; axis <= Number(header.NAXIS ?? 0); axis += 1) {
    axes.push(Number(header[`NAXIS${axis}`]));
  }

  const wcs = {};
  const tableColumns = [];

  for (const [key, value] of Object.entries(header)) {
    if (
      key.startsWith('CTYPE')
      || key.startsWith('CRPIX')
      || key.startsWith('CRVAL')
      || key.startsWith('CDELT')
      || key.startsWith('CROTA')
      || key.startsWith('CD')
      || key.startsWith('PC')
      || key.startsWith('PV')
      || key.startsWith('RADESYS')
      || key.startsWith('EQUINOX')
    ) {
      wcs[key] = value;
    }
  }

  const fieldCount = Number(header.TFIELDS ?? 0);

  for (let field = 1; field <= fieldCount; field += 1) {
    tableColumns.push({
      index: field,
      name: header[`TTYPE${field}`] ?? null,
      format: header[`TFORM${field}`] ?? null,
      unit: header[`TUNIT${field}`] ?? null,
      dimension: header[`TDIM${field}`] ?? null,
    });
  }

  return {
    index,
    offset,
    headerBytes: parsed.headerBytes,
    dataOffset: offset + parsed.headerBytes,
    extensionName: header.EXTNAME ?? null,
    ...classification,
    bitpix: Number(header.BITPIX),
    naxis: Number(header.NAXIS),
    axes,
    dataBytes,
    paddedDataBytes,
    nextHduOffset: offset + parsed.headerBytes + paddedDataBytes,
    pcount: Number(header.PCOUNT ?? 0),
    gcount: Number(header.GCOUNT ?? 1),
    fields: header.TFIELDS ?? null,
    tableColumns,
    healpix: classification.healpixCandidate
      ? {
          pixelType: header.PIXTYPE ?? null,
          ordering: header.ORDERING ?? null,
          nside: header.NSIDE ?? null,
          firstPixel: header.FIRSTPIX ?? null,
          lastPixel: header.LASTPIX ?? null,
          coordinateSystem: header.COORDSYS ?? null,
          indexScheme: header.INDXSCHM ?? null,
          polarizationConvention: header.POLCCONV ?? null,
          object: header.OBJECT ?? null,
          unit: header.BUNIT ?? null,
        }
      : null,
    wcs,
  };
}


export function inspectFitsBuffer(buffer, options = {}) {
  const maxHdus = options.maxHdus ?? DEFAULT_MAX_HDUS;
  const hdus = [];

  if (!Buffer.isBuffer(buffer)) {
    throw new TypeError('FITS input must be a Buffer');
  }

  if (buffer.length < FITS_BLOCK_SIZE) {
    return {
      hdus,
      complete: false,
      stoppedReason: 'insufficient_bytes_for_first_header',
    };
  }

  if (buffer.subarray(0, 8).toString('ascii') !== 'SIMPLE  ') {
    throw new Error('Missing FITS SIMPLE signature');
  }

  let offset = 0;
  let stoppedReason = 'maximum_hdu_count_reached';

  while (hdus.length < maxHdus) {
    if (offset >= buffer.length) {
      stoppedReason = 'next_hdu_header_outside_available_bytes';
      break;
    }

    const parsed = readHeaderCards(buffer, offset);

    if (!parsed.complete) {
      stoppedReason = parsed.reason;
      break;
    }

    const hdu = summarizeHdu(hdus.length, offset, parsed);
    hdus.push(hdu);

    if (hdu.dataBytes > 0) {
      const dataStart = offset + parsed.headerBytes;
      const dataEnd = dataStart + hdu.paddedDataBytes;

      if (dataEnd > buffer.length) {
        stoppedReason = 'next_hdu_header_outside_available_bytes';
        break;
      }

      offset = dataEnd;
    } else {
      offset += parsed.headerBytes;
    }

    if (offset >= buffer.length) {
      stoppedReason = 'next_hdu_header_outside_available_bytes';
      break;
    }
  }

	return {
	  hdus,
	  headerInspectionStoppedNormally:
		hdus.length > 0
		&& stoppedReason === 'next_hdu_header_outside_available_bytes',
	  inspectionScopeComplete: false,
	  stoppedReason,
	};
}

async function boundedGet(url, options) {
  const parsedUrl = new URL(url);

  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Only HTTPS FITS URLs are permitted');
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs,
  );

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Range: `bytes=0-${options.rangeBytes - 1}`,
        'Accept-Encoding': 'identity',
      },
      signal: controller.signal,
      redirect: 'follow',
    });

    if (!response.ok && response.status !== 206) {
      throw new Error(`HTTP ${response.status}`);
    }

    const chunks = [];
    let totalBytes = 0;

    if (response.body) {
      for await (const chunk of response.body) {
        const buffer = Buffer.from(chunk);
        totalBytes += buffer.length;

        if (totalBytes > options.rangeBytes) {
          throw new Error('Server returned more bytes than the configured limit');
        }

        chunks.push(buffer);
      }
    }

    const contentRange = response.headers.get('content-range');
    const rangeSupported = response.status === 206;

    return {
      status: response.status,
      contentRange,
      rangeSupported,
      contentType: response.headers.get('content-type'),
      contentLength: response.headers.get('content-length'),
      bytes: Buffer.concat(chunks),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function isGzipUrl(url) {
  return /\.fits\.gz(?:[?#]|$)/i.test(url);
}

function isFitsUrl(url) {
  return /\.fits(?:\.gz)?(?:[?#]|$)/i.test(url);
}

function inspectGzipPrefix(compressed, options = {}) {
  const maxDecompressedBytes =
    options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES;
  const maxHdus = options.maxHdus ?? DEFAULT_MAX_HDUS;

  return new Promise((resolve, reject) => {
    const gunzip = zlib.createGunzip();
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    let inspection = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;

      gunzip.destroy();
      resolve(result);
    };

    gunzip.on('data', (chunk) => {
      if (settled) return;

      const buffer = Buffer.from(chunk);
      const remaining = maxDecompressedBytes - totalBytes;

      if (remaining <= 0) {
        finish({
          ...(inspection ?? { hdus: [] }),
          decompressedBytes: totalBytes,
          stoppedReason: 'maximum_decompressed_bytes_reached',
          decompressionComplete: false,
        });
        return;
      }

      const accepted = buffer.subarray(0, remaining);

      chunks.push(accepted);
      totalBytes += accepted.length;

      const combined = Buffer.concat(chunks);
      inspection = inspectFitsBuffer(combined, { maxHdus });

      const foundTable = inspection.hdus.some(
        (hdu) => hdu.binaryTableCandidate || hdu.asciiTableCandidate,
      );

      const foundImage = inspection.hdus.some(
        (hdu) => hdu.imageCandidate,
      );

      const enoughInformation =
        foundTable
        || (foundImage && inspection.hdus.length >= 1)
        || inspection.hdus.length >= maxHdus;

      if (enoughInformation) {
        finish({
          ...inspection,
          decompressedBytes: totalBytes,
          stoppedReason: 'target_hdu_headers_inspected',
          decompressionComplete: false,
        });
        return;
      }

      if (totalBytes >= maxDecompressedBytes) {
        finish({
          ...inspection,
          decompressedBytes: totalBytes,
          stoppedReason: 'maximum_decompressed_bytes_reached',
          decompressionComplete: false,
        });
      }
    });

    gunzip.on('error', (error) => {
      if (settled) return;

      // A bounded HTTP Range commonly ends before the gzip stream ends.
      // Preserve successfully decompressed FITS headers if available.
      if (inspection?.hdus?.length) {
        finish({
          ...inspection,
          decompressedBytes: totalBytes,
          stoppedReason: 'compressed_range_ended_before_gzip_stream',
          decompressionComplete: false,
          gzipError: error.message,
        });
        return;
      }

      reject(error);
    });

    gunzip.on('end', () => {
      if (settled) return;

      finish({
        ...(inspection ?? { hdus: [] }),
        decompressedBytes: totalBytes,
        stoppedReason: 'gzip_stream_ended',
        decompressionComplete: true,
      });
    });

    gunzip.end(compressed);
  });
}

function extractRecords(document) {
  if (Array.isArray(document)) return document;
  if (Array.isArray(document?.records)) return document.records;
  if (Array.isArray(document?.observations)) return document.observations;
  if (Array.isArray(document?.data?.records)) return document.data.records;

  throw new Error('Could not locate records array in input JSON');
}

function getTargetUrl(target) {
  return target.url
    ?? target.productUrl
    ?? target.product_url
    ?? target.downloadUrl
    ?? target.download_url
    ?? null;
}

function normalizeTarget(target, index) {
  const url = getTargetUrl(target);

  return {
    index,
    label: target.label ?? target.title ?? `FITS target ${index + 1}`,
    sourceRecordId:
      target.source_record_id
      ?? target.record_id
      ?? target.id
      ?? null,
    instrument: target.instrument ?? null,
    platform: target.platform ?? null,
    url,
  };
}

export function selectFitsTargets(records) {
  const representatives = chooseRepresentative(records);

  if (!Array.isArray(representatives)) {
    throw new Error('chooseRepresentative() did not return an array');
  }

  return representatives
    .map(normalizeTarget)
    .filter((target) => target.url && isFitsUrl(target.url));
}

export async function inspectTarget(target, options = {}) {
  const url = target.url;

  if (!url || !isFitsUrl(url)) {
    return {
      ...target,
      status: 'skipped_not_fits',
      hdus: [],
    };
  }

  try {
    const response = await boundedGet(url, options);

    const base = {
      ...target,
      http: {
        status: response.status,
        contentRange: response.contentRange,
        rangeSupported: response.rangeSupported,
        contentType: response.contentType,
        contentLength: response.contentLength,
        bytesRead: response.bytes.length,
      },
      compression: isGzipUrl(url) ? 'gzip' : 'none',
      fullFileDownloaded: false,
      fullGzipIntegrityChecked: false,
    };

    let inspection;

    if (isGzipUrl(url)) {
      if (response.bytes.length < 2
          || response.bytes[0] !== 0x1f
          || response.bytes[1] !== 0x8b) {
        throw new Error('Invalid gzip signature');
      }

      inspection = await inspectGzipPrefix(response.bytes, options);

      return {
        ...base,
        ...inspection,
        status: inspection.hdus?.length
          ? 'gzip_fits_hdu_headers_inspected'
          : 'gzip_fits_inspection_incomplete',
      };
    }

    inspection = inspectFitsBuffer(response.bytes, options);

    return {
      ...base,
      ...inspection,
      status: inspection.hdus.length
        ? 'fits_hdu_headers_inspected'
        : 'fits_inspection_incomplete',
    };
  } catch (error) {
    return {
      ...target,
      status: 'request_or_inspection_failed',
      error: error.message,
      hdus: [],
      fullFileDownloaded: false,
      fullGzipIntegrityChecked: false,
    };
  }
}

export async function runInspection(options = {}) {
  const inputPath = path.resolve(options.input ?? DEFAULT_INPUT);
  const outputPath = path.resolve(options.output ?? DEFAULT_OUTPUT);

  const document = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  const records = extractRecords(document);
  const targets = selectFitsTargets(records);

  const results = [];

  for (const target of targets) {
    results.push(await inspectTarget(target, options));
  }

  const summary = {
    selected: targets.length,
    fits_headers_inspected: results.filter(
      (item) => item.hdus?.length > 0,
    ).length,
    image_hdu_candidates: results.filter(
      (item) => item.hdus?.some((hdu) => hdu.imageCandidate),
    ).length,
    binary_table_candidates: results.filter(
      (item) => item.hdus?.some((hdu) => hdu.binaryTableCandidate),
    ).length,
    healpix_candidates: results.filter(
      (item) => item.hdus?.some((hdu) => hdu.healpixCandidate),
    ).length,
    failed: results.filter(
      (item) => item.status === 'request_or_inspection_failed',
    ).length,
  };

  const output = {
    generated_utc: new Date().toISOString(),
    input_file: options.input ?? DEFAULT_INPUT,
    policy: {
      controlled_sample_only: true,
      full_files_downloaded: false,
      full_gzip_integrity_checked: false,
      max_range_bytes: options.rangeBytes ?? DEFAULT_RANGE_BYTES,
      max_decompressed_bytes:
        options.maxDecompressedBytes ?? DEFAULT_MAX_DECOMPRESSED_BYTES,
      max_hdus: options.maxHdus ?? DEFAULT_MAX_HDUS,
      gallery_media_qualification: false,
    },
    summary,
    results,
  };

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`);

  return output;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await runInspection(options);

  console.log(JSON.stringify(result.summary, null, 2));
  console.log(`Output: ${path.resolve(options.output)}`);
}

if (process.argv[1]
    && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
