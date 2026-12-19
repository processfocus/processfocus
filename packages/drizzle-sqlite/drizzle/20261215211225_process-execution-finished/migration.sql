CREATE INDEX pf_process_execution_finished_idx
ON pf_process_execution (process_state_id, finished_at)
WHERE _deleted = 0 AND finished_at IS NOT NULL;
