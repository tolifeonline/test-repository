export function assessEligibility(record) {
  const basis=[];
  if ([2025,2026].includes(Number(record.observation_year))) basis.push("observation_2025_2026");
  if ([2025,2026].includes(Number(record.release_year)) && record.substantive_new_science===true)
    basis.push("substantive_scientific_release_2025_2026");
  if (basis.length) return {status:"eligible",basis};
  if ([2025,2026].includes(Number(record.release_year)) && record.substantive_new_science!==true)
    return {status:"needs_review",reason:"Recent release date exists, but substantive new science is not established."};
  if (record.observation_year==null && record.release_year==null)
    return {status:"needs_review",reason:"No reliable observation or release year is available."};
  return {status:"excluded",reason:"No qualifying 2025/2026 observation or substantive scientific release."};
}
