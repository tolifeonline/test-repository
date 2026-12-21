export function normalizeRecord(input) {
  return {
    observatory:input.observatory??"Unknown", source_archive:input.source_archive??null,
    source_record_id:input.source_record_id??null, title:input.title??"Untitled candidate",
    product_type:input.product_type??null, instrument:input.instrument??null,
    target:input.target??null, observation_date:input.observation_date??null,
    observation_year:input.observation_year??null, release_date:input.release_date??null,
    release_year:input.release_year??null, substantive_new_science:input.substantive_new_science===true,
    access_url:input.access_url??null, data_url:input.data_url??null,
    source_url:input.source_url??null, source_query_url:input.source_query_url??null,
    download_candidates:input.download_candidates??[], notes:input.notes??"", ...input
  };
}
