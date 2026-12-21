#!/usr/bin/env node
import { discoverEuclid } from './euclid.js';
import { discoverHerschel } from './herschel.js';
import { discoverPlanck } from './planck.js';

import { assessEligibility } from '../scripts/eligibility.js';
import { normalizeRecord } from '../scripts/metadata.js';
import { writeJson } from '../scripts/output.js';

const sources = { euclid: discoverEuclid, herschel: discoverHerschel, planck: discoverPlanck };

function args(argv) {
  const out = { observatory: "all", output: "output/discovery-shortlist.json", limit: 100 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--observatory") out.observatory = argv[++i];
    else if (argv[i] === "--output") out.output = argv[++i];
    else if (argv[i] === "--limit") out.limit = Number(argv[++i]);
    else if (argv[i] === "--help" || argv[i] === "-h") out.help = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return out;
}

async function main() {
  const opt = args(process.argv.slice(2));
  if (opt.help) {
    console.log("Usage: node adapter.js [--observatory all|euclid|herschel|planck] [--output FILE] [--limit N]");
    return;
  }
  if (!["all", ...Object.keys(sources)].includes(opt.observatory)) throw new Error("Invalid observatory");
  if (!Number.isInteger(opt.limit) || opt.limit < 1) throw new Error("--limit must be a positive integer");

  const names = opt.observatory === "all" ? Object.keys(sources) : [opt.observatory];
  const records = [], errors = [];
  for (const name of names) {
    try {
      for (const item of await sources[name]({ limit: opt.limit })) {
        const record = normalizeRecord(item);
        record.eligibility = assessEligibility(record);
        record.discovery_stage = "candidate_only";
        record.binary_validated = false;
        record.media_qualified = false;
        records.push(record);
      }
    } catch (e) { errors.push({ observatory: name, error: e.message }); }
  }
  const rank = s => ({ eligible: 0, needs_review: 1, excluded: 2 }[s] ?? 3);
  records.sort((a,b) => rank(a.eligibility.status)-rank(b.eligibility.status) ||
    a.observatory.localeCompare(b.observatory) || a.title.localeCompare(b.title));
  const result = {
    generated_utc: new Date().toISOString(),
    policy: {
      eligible_years: [2025, 2026],
      rule: "Observation in 2025/2026 OR substantive new scientific release/reprocessing in 2025/2026.",
      archive_migration_alone_is_not_eligible: true,
      original_observation_date_must_be_preserved: true,
      discovery_is_not_scientific_or_media_validation: true
    },
    records, errors,
    counts: {
      total: records.length,
      eligible: records.filter(x => x.eligibility.status === "eligible").length,
      needs_review: records.filter(x => x.eligibility.status === "needs_review").length,
      excluded: records.filter(x => x.eligibility.status === "excluded").length
    }
  };
  await writeJson(opt.output, result);
  console.log(JSON.stringify(result.counts, null, 2));
  console.log(`Wrote ${opt.output}`);
  if (errors.length) process.exitCode = 1;
}
main().catch(e => { console.error(e.stack || e.message); process.exitCode = 1; });
