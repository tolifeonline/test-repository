const ENDPOINT = "https://irsa.ipac.caltech.edu/TAP/sync";
const START_MJD = 60676, END_MJD = 61407; // 2025-01-01 to 2027-01-01

function csv(text) {
  const rows=[]; let row=[], field="", quoted=false;
  for (let i=0;i<text.length;i++) {
    const c=text[i];
    if (quoted) {
      if (c === '"' && text[i+1] === '"') { field+='"'; i++; }
      else if (c === '"') quoted=false; else field+=c;
    } else if (c === '"') quoted=true;
    else if (c === ",") { row.push(field); field=""; }
    else if (c === "\n") { row.push(field); rows.push(row); row=[]; field=""; }
    else if (c !== "\r") field+=c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const heads=rows.shift().map(x=>x.trim());
  return rows.filter(r=>r.some(x=>x!=="")).map(r=>Object.fromEntries(heads.map((h,i)=>[h,r[i]??""])));
}
const num = v => v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
function year(mjd) {
  const n=num(mjd);
  return n == null ? null : new Date((n-40587)*86400000).getUTCFullYear();
}

export async function discoverEuclid({limit=100, fetchImpl=fetch}={}) {
  const adql=`SELECT TOP ${Math.floor(limit)} obs_collection, obs_id, obs_publisher_did,
    dataproduct_type, instrument_name, target_name, t_min, t_max, s_ra, s_dec,
    em_min, em_max, access_url, access_format, obs_title
    FROM ivoa.obscore
    WHERE (obs_collection LIKE '%Euclid%' OR obs_collection LIKE '%euclid%')
    AND t_max >= ${START_MJD} AND t_min < ${END_MJD} ORDER BY t_max DESC`.replace(/\s+/g," ").trim();
  const url=new URL(ENDPOINT);
  url.search=new URLSearchParams({REQUEST:"doQuery",LANG:"ADQL",FORMAT:"csv",QUERY:adql});
  const response=await fetchImpl(url);
  if (!response.ok) throw new Error(`Euclid TAP HTTP ${response.status}`);
  return csv(await response.text()).map(r=>({
    observatory:"Euclid", source_archive:"NASA/IPAC IRSA Euclid Archive",
    source_record_id:r.obs_id||r.obs_publisher_did||null,
    title:r.obs_title||r.target_name||"Euclid observation",
    product_type:r.dataproduct_type||null, instrument:r.instrument_name||null,
    target:r.target_name||null, observation_start_mjd:num(r.t_min),
    observation_end_mjd:num(r.t_max), observation_year:year(r.t_min),
    observation_date:null, release_year:null, substantive_new_science:false,
    access_url:r.access_url||null, access_format:r.access_format||null,
    sky_position_deg:{ra:num(r.s_ra),dec:num(r.s_dec)},
    wavelength_bounds_m:{min:num(r.em_min),max:num(r.em_max)},
    source_query_url:url.toString(),
    notes:"Observation-level discovery only. Join to Euclid release metadata before final qualification."
  }));
}
