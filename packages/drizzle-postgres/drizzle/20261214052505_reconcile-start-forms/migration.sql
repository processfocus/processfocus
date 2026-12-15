-- Keep the Dashboard's latest saved values. The update trigger advances
-- updated_at so existing replicas receive tombstones for the older IDs.
UPDATE pf_process_state
SET _deleted = true
WHERE id IN (
  SELECT id
  FROM (
    SELECT id, row_number() OVER (
      PARTITION BY started_by_user, process_id
      ORDER BY updated_at DESC, id DESC
    ) AS draft_rank
    FROM pf_process_state
    WHERE started_by_user IS NOT NULL AND _deleted = false
      AND NOT EXISTS (
        SELECT 1 FROM pf_process_execution
        WHERE process_state_id = pf_process_state.id AND _deleted = false
      )
  ) AS drafts
  WHERE draft_rank > 1
);
