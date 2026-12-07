
import { getXMMObservations } from '../observations/heasarc-xmm.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OUTPUT_DIR = path.resolve(__dirname, '../.tmp');
const OUTPUT_FILE = path.join(OUTPUT_DIR, 'xmm-latest.json');
const MAX_OBSERVATIONS = 20;

function validateObservations(observations) {
  if (!Array.isArray(observations)) {
    throw new Error('Adapter did not return an observations array.');
  }

  if (observations.length === 0) {
    throw new Error(
      'No XMM observations returned. Existing output preserved.'
    );
  }

  for (const [index, observation] of observations.entries()) {
    if (!observation || !observation.observationId) {
      throw new Error(
        `Observation ${index + 1} has no observationId.`
      );
    }

    if (
      !Array.isArray(observation.media) ||
      observation.media.length === 0
    ) {
      throw new Error(
        `Observation ${observation.observationId} has no media. Existing output preserved.`
      );
    }

    if (observation.media.length > 5) {
      throw new Error(
        `Observation ${observation.observationId} exceeds the five-image limit.`
      );
    }

    for (const media of observation.media) {
      if (
        !media.imageUrl ||
        !media.imageUrl.startsWith('https://')
      ) {
        throw new Error(
          `Invalid media URL in observation ${observation.observationId}.`
        );
      }
    }
  }
}

async function main() {
  console.log('Starting XMM extraction from HEASARC and ESA XSA...');
  console.log(`Maximum observations: ${MAX_OBSERVATIONS}`);

  const observations = await getXMMObservations(MAX_OBSERVATIONS);

  validateObservations(observations);

  const output = {
    mission: 'XMM',
    updatedAt: new Date().toISOString(),
    count: observations.length,
    observations
  };

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  const temporaryFile = `${OUTPUT_FILE}.tmp`;

  fs.writeFileSync(
    temporaryFile,
    JSON.stringify(output, null, 2),
    'utf8'
  );

  // Verify the written JSON before replacing the previous output.
  const verification = JSON.parse(
    fs.readFileSync(temporaryFile, 'utf8')
  );

  validateObservations(verification.observations);

  if (verification.mission !== 'XMM') {
    throw new Error('Output verification failed: incorrect mission.');
  }

  fs.renameSync(temporaryFile, OUTPUT_FILE);

  const totalMedia = observations.reduce(
    (total, item) => total + item.media.length,
    0
  );

  console.log('');
  console.log('XMM EXTRACTION SUCCESSFUL');
  console.log(`Observations: ${observations.length}`);
  console.log(`Media files: ${totalMedia}`);
  console.log(`Output: ${OUTPUT_FILE}`);
}

main().catch(error => {
  console.error('');
  console.error('XMM EXTRACTION FAILED');
  console.error(error);
  process.exitCode = 1;
});
