// Use the same latest-analysis order as the single-stop investigation.
export const SUMMARY_BATCH_SQL = `
  WITH requested AS (
    SELECT json_extract(value, '$[0]') AS machine_id, json_extract(value, '$[1]') AS shift_id,
      json_extract(value, '$[2]') AS stop_id, json_extract(value, '$[3]') AS fingerprint
    FROM json_each(?)
  )
  SELECT r.machine_id, r.shift_id, r.stop_id, r.fingerprint, d.category, d.revision,
    latest.response AS latest_response, linked.response AS linked_response,
    (linked.id IS NOT NULL AND linked.id = latest.id) AS same_analysis,
    CASE WHEN d.category IS NULL THEN EXISTS (
      SELECT 1 FROM decisions AS older
      WHERE older.machine_id = r.machine_id AND older.shift_id = r.shift_id
        AND older.stop_id = r.stop_id AND older.fingerprint <> r.fingerprint
    ) ELSE 0 END AS stale
  FROM requested AS r
  LEFT JOIN decisions AS d ON d.machine_id = r.machine_id AND d.shift_id = r.shift_id
    AND d.stop_id = r.stop_id AND d.fingerprint = r.fingerprint
  LEFT JOIN ai_analyses AS latest ON latest.rowid = (
    SELECT a.rowid FROM ai_analyses AS a
    WHERE a.machine_id = r.machine_id AND a.shift_id = r.shift_id
      AND a.stop_id = r.stop_id AND a.fingerprint = r.fingerprint
    ORDER BY a.rowid DESC LIMIT 1
  )
  LEFT JOIN ai_analyses AS linked ON linked.id = d.analysis_id
    AND linked.machine_id = r.machine_id AND linked.shift_id = r.shift_id
    AND linked.stop_id = r.stop_id AND linked.fingerprint = r.fingerprint
`;
