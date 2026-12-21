// Herschel stopped observing in 2013. These are new 2026 reprocessing/release families.
const candidates = [
  {
    source_record_id:"HPPSC2",
    title:"Herschel PACS Point Source Catalog 2 (HPPSC2)",
    product_type:"reprocessed_scientific_catalogue", instrument:"PACS",
    release_year:2026, substantive_new_science:true,
    source_url:"https://irsa.ipac.caltech.edu/data/Herschel/HPPSC2/overview.html",
    data_url:"https://irsa.ipac.caltech.edu/data/Herschel/HPPSC2/",
    notes:"2026 reanalysis of PACS photometry using improved extraction and machine-learning methods. Resolve catalogue entries to maps/cutouts and original observation dates."
  },
  {
    source_record_id:"SPIRE-HPDP-2026",
    title:"Herschel SPIRE Highly Processed Data Products (2026 release)",
    product_type:"reprocessed_spectral_cubes_and_calibration_products", instrument:"SPIRE",
    release_year:2026, substantive_new_science:true,
    source_url:"https://irsa.ipac.caltech.edu/Missions/herschel.html",
    data_url:"https://archives.esac.esa.int/hsa/archive-help/cl/product_access/product_access.html",
    notes:"2026 release includes regridded hyperspectral cubes for mapping observations. Resolve exact product IDs and original dates."
  },
  {
    source_record_id:"HIFI-HPDP-2026",
    title:"Herschel HIFI Highly Processed Data Products (2026 release)",
    product_type:"reprocessed_spectral_maps", instrument:"HIFI",
    release_year:2026, substantive_new_science:true,
    source_url:"https://irsa.ipac.caltech.edu/Missions/herschel.html",
    data_url:"https://archives.esac.esa.int/hsa/archive-help/cl/product_access/product_access.html",
    notes:"2026 expert-processed spectral maps/scans. Test whether spatially meaningful media can be generated."
  }
];
export async function discoverHerschel({limit=100}={}) {
  return candidates.slice(0,limit).map(x=>({
    observatory:"Herschel", source_archive:"ESA Herschel Science Archive / NASA-IPAC IRSA",
    ...x, observation_year:null, observation_date:null,
    notes:`${x.notes} Herschel operations ended in 2013; these are new releases/reprocessing of archival observations, not recent observations.`
  }));
}
