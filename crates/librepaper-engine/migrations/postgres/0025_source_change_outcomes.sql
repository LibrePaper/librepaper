-- Sync pushes retain a short actor-scoped receipt so retries survive label
-- trimming. The payload remains bounded by operation_outcomes' JSON limit.
ALTER TABLE operation_outcomes DROP CONSTRAINT operation_outcomes_tool_check;
ALTER TABLE operation_outcomes
    ADD CONSTRAINT operation_outcomes_tool_check CHECK (
        tool IN ('document_propose', 'document_apply', 'document_comment', 'document_files', 'document_withdraw', 'source_change')
    );
