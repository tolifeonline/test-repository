const DATA_PAGE="https://lambda.gsfc.nasa.gov/product/spt/spt3g_compton_y_map_get.html";
const INFO_PAGE="https://lambda.gsfc.nasa.gov/product/spt/spt3g_compton_y_map_info.html";

export function extractDownloadLinks(html, baseUrl) {
  const found=[], re=/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m=re.exec(html))!==null) {
    const href=m[1].trim(), label=m[2].replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
    if (!/\.(fits?|fits\.gz|zip|npy)(?:[?#].*)?$/i.test(href)) continue;
    try { found.push({label:label||href.split("/").pop(),url:new URL(href,baseUrl).toString()}); } catch {}
  }
  return [...new Map(found.map(x=>[x.url,x])).values()];
}
export async function discoverPlanck({fetchImpl=fetch}={}) {
  const response=await fetchImpl(DATA_PAGE,{headers:{"User-Agent":"AstronomicalTime-Discovery/0.1","Accept":"text/html"}});
  if (!response.ok) throw new Error(`NASA LAMBDA HTTP ${response.status}`);
  const html=await response.text();
  return [{
    observatory:"Planck (joint SPT-3G + Planck product)",
    source_archive:"NASA LAMBDA", source_record_id:"SPT-3G-D1-Compton-y",
    title:"SPT-3G D1 thermal Sunyaev-Zel'dovich Compton-y maps",
    product_type:"joint_reconstructed_compton_y_maps",
    instrument:"Planck LFI/HFI input maps + SPT-3G",
    observation_year:2020,
    observation_date:"SPT-3G input observations: 2019–2020; Planck input is archival",
    release_year:2026, substantive_new_science:true,
    source_url:INFO_PAGE, data_url:DATA_PAGE,
    download_candidates:extractDownloadLinks(html,DATA_PAGE),
    notes:"New 2026 joint scientific product, not a recent Planck observation or Planck-only map. Verify provenance and file types."
  }];
}
