-- System baseline. Keep this directory name: existing databases have already recorded it.
DO $$
BEGIN
  IF to_regclass('public.pf_user') IS NOT NULL THEN
    RAISE EXCEPTION 'Existing system schema without the current baseline. Run the pre-squash release migrations before upgrading.';
  END IF;
END;
$$;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS citext;
--> statement-breakpoint
CREATE TABLE public.pf_audit_event (
    id character varying(41) NOT NULL,
    audit_kind character varying(16) NOT NULL,
    occurred_at timestamp without time zone NOT NULL,
    audit_details jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_calendar_period (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    period_kind character varying(64) NOT NULL,
    period_title public.citext NOT NULL,
    period_start timestamp without time zone NOT NULL,
    period_end timestamp without time zone NOT NULL,
    period_active boolean NOT NULL,
    period_schedule jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT period_title_length_check CHECK ((length((period_title)::text) <= 256))
);
--> statement-breakpoint
CREATE TABLE public.pf_completed_job (
    id character varying(41) NOT NULL,
    queue character varying(512) NOT NULL,
    job_id character varying(1024) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_date_exception (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    exception_date timestamp without time zone NOT NULL,
    exception_slots jsonb NOT NULL,
    exception_note public.citext,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_delegation (
    id character varying(41) NOT NULL,
    owner_provider_user character varying(41) NOT NULL,
    delegation_name character varying(128) NOT NULL,
    active_delegation_name character varying(128),
    secret_revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    view_only boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_delegation_history (
    id character varying(41) NOT NULL,
    delegation_id character varying(41) NOT NULL,
    secret_generation_id character varying(41) NOT NULL,
    actor_provider_user character varying(41) NOT NULL,
    delegation_event character varying(32) NOT NULL,
    secret_issued_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    old_delegation_name character varying(128),
    new_delegation_name character varying(128),
    actor_delegation character varying(41),
    actor_secret_generation character varying(41)
);
--> statement-breakpoint
CREATE TABLE public.pf_document_store (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    name public.citext NOT NULL,
    path character varying(2048) NOT NULL,
    accepted_types jsonb,
    size_limit integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE TABLE public.pf_external_participant (
    id character varying(41) NOT NULL,
    email character varying(320) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_file (
    id character varying(41) NOT NULL,
    document_store_id character varying(41) NOT NULL,
    file_size integer,
    media_kind character varying(256),
    upload_pending boolean DEFAULT true NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_flow (
    id character varying(41) NOT NULL,
    flow_key character varying(128) NOT NULL,
    source_step character varying(41) NOT NULL,
    target_step character varying(41) NOT NULL,
    condition public.citext,
    schedule public.citext,
    fallback_branch boolean DEFAULT false NOT NULL,
    error_branch boolean DEFAULT false NOT NULL,
    error_tags jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    deadline_name character varying(100),
    interrupting boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_holiday_instance (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    holiday_title public.citext NOT NULL,
    holiday_rule jsonb NOT NULL,
    holiday_date timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT holiday_title_length_check CHECK ((length((holiday_title)::text) <= 256))
);
--> statement-breakpoint
CREATE TABLE public.pf_invitation (
    id character varying(41) NOT NULL,
    invitation_id character varying(128) NOT NULL,
    email character varying(320) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    invitation_status character varying(32) DEFAULT 'pending'::character varying NOT NULL,
    invitation_source character varying(32) DEFAULT 'legacy'::character varying NOT NULL,
    invitation_pending_email character varying(320),
    invitation_accepted_at timestamp without time zone,
    invitation_accepted_by_provider character varying(64),
    invitation_accepted_by_subject character varying(256),
    accepted_by_provider_user character varying(41),
    invitation_legacy_closed_at timestamp without time zone,
    invitation_legacy_closure_reason character varying(128),
    registration_token_hash character varying(64),
    registration_encryption_version integer,
    registration_encryption_nonce character varying(24),
    registration_authentication_tag character varying(32),
    registration_encrypted_token public.citext,
    registration_link_expires_at timestamp without time zone,
    registration_link_generated_at timestamp without time zone,
    registration_link_generated_by character varying(256),
    registration_link_revealed_at timestamp without time zone,
    registration_link_revealed_by character varying(256),
    registration_link_revoked_at timestamp without time zone,
    registration_link_revoked_by character varying(256),
    registration_link_generation integer
);
--> statement-breakpoint
CREATE TABLE public.pf_invitation_role (
    id character varying(41) NOT NULL,
    invitation_id character varying(41) NOT NULL,
    role_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_job_queue (
    id character varying(41) NOT NULL,
    queue character varying(512) NOT NULL,
    job_payload jsonb NOT NULL,
    job_attempts integer DEFAULT 0 NOT NULL,
    job_retry_limit integer DEFAULT 5 NOT NULL,
    available_at timestamp without time zone DEFAULT now() NOT NULL,
    locked_until timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    claim_receipt character varying(64),
    terminal_at timestamp without time zone,
    terminal_reason public.citext,
    terminal_outcome character varying(32),
    redriven_from character varying(64)
);
--> statement-breakpoint
CREATE TABLE public.pf_not_started_job (
    id character varying(41) NOT NULL,
    queue character varying(512) NOT NULL,
    job_id character varying(1024) NOT NULL,
    not_started_reason public.citext NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_oauth_client (
    id character varying(41) NOT NULL,
    client_id character varying(128) NOT NULL,
    client_secret_hash character varying(256) NOT NULL,
    audience character varying(128) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    workload_trust jsonb,
    aws_role_bindings jsonb
);
--> statement-breakpoint
CREATE TABLE public.pf_oauth_provider (
    id character varying(41) NOT NULL,
    provider_name character varying(64) NOT NULL,
    provider_config jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_oauth_storage (
    id character varying(41) NOT NULL,
    oauth_key character varying(2048) NOT NULL,
    key_kind character varying(64) NOT NULL,
    key_value jsonb NOT NULL,
    key_expiry timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_org_unit (
    id character varying(41) NOT NULL,
    name public.citext NOT NULL,
    org_unit_level character varying(64) NOT NULL,
    parent_org_unit character varying(41),
    path character varying(2048) NOT NULL,
    acronym public.citext,
    timezone character varying(64) DEFAULT 'UTC'::character varying NOT NULL,
    start_day_of_week integer DEFAULT 0,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT acronym_length_check CHECK ((length((acronym)::text) <= 64)),
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE TABLE public.pf_passkey_credential (
    id character varying(41) NOT NULL,
    user_id character varying(41) NOT NULL,
    passkey_credential_id character varying(2048) NOT NULL,
    passkey_public_key character varying(2048) NOT NULL,
    signature_counter character varying(16) NOT NULL,
    passkey_transports jsonb,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    passkey_name character varying(128),
    passkey_last_used_at timestamp without time zone
);
--> statement-breakpoint
CREATE TABLE public.pf_permitted_client_role (
    id character varying(41) NOT NULL,
    oauth_client_id character varying(41) NOT NULL,
    role_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_permitted_role (
    id character varying(41) NOT NULL,
    provider_user_id character varying(41) NOT NULL,
    role_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_phase (
    id character varying(41) NOT NULL,
    process_id character varying(41) NOT NULL,
    name public.citext NOT NULL,
    path character varying(2048) NOT NULL,
    phase_order integer NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE TABLE public.pf_process (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    name public.citext NOT NULL,
    path character varying(2048) NOT NULL,
    purpose public.citext NOT NULL,
    sla_value integer,
    sla_unit character varying(16),
    sla_warning integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE TABLE public.pf_process_execution (
    id character varying(41) NOT NULL,
    process_state_id character varying(41) NOT NULL,
    finished_at timestamp without time zone,
    business_duration integer,
    abandoned_at timestamp without time zone,
    abandoned_reason public.citext,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    without_waiting boolean DEFAULT false NOT NULL,
    not_started_reason public.citext,
    restart_attempt_id character varying(36)
);
--> statement-breakpoint
CREATE TABLE public.pf_process_state (
    id character varying(41) NOT NULL,
    process_id character varying(41) NOT NULL,
    start_step character varying(41) NOT NULL,
    state jsonb NOT NULL,
    started_by_user character varying(41),
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    started_by_external_participant character varying(41),
    started_by_role character varying(41),
    CONSTRAINT single_starter_check CHECK (((started_by_user IS NULL) OR (started_by_external_participant IS NULL)))
);
--> statement-breakpoint
CREATE TABLE public.pf_to_do (
    id character varying(41) NOT NULL,
    process_execution_id character varying(41) NOT NULL,
    flow_id character varying(41) NOT NULL,
    completed_by_user character varying(41),
    assigned_to_provider_user character varying(41),
    business_duration integer,
    sla_target_at timestamp without time zone,
    sla_warning_at timestamp without time zone,
    failure_reason public.citext,
    item_data jsonb,
    barrier_scheduled_flow_id character varying(41),
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    completed_by_external_participant character varying(41),
    completed_by_role character varying(41),
    correction_required_at timestamp without time zone,
    correction_failure_reason public.citext,
    correction_invitation_attempt_id character varying(41),
    not_started_reason public.citext,
    external_write_attempt_id character varying(36),
    restart_attempt_id character varying(36),
    interrupted_at timestamp without time zone,
    completion_fingerprint character varying(64),
    CONSTRAINT single_completer_check CHECK (((completed_by_user IS NULL) OR (completed_by_external_participant IS NULL)))
);
--> statement-breakpoint
CREATE VIEW public.pf_process_its_active_processes AS
 SELECT pf_process.id,
    count(DISTINCT pf_to_do.id) AS active_processes
   FROM (((public.pf_process
     LEFT JOIN public.pf_process_state ON ((((pf_process_state.process_id)::text = (pf_process.id)::text) AND (pf_process_state._deleted = false))))
     LEFT JOIN public.pf_process_execution ON ((((pf_process_execution.process_state_id)::text = (pf_process_state.id)::text) AND (pf_process_execution._deleted = false))))
     LEFT JOIN public.pf_to_do ON ((((pf_to_do.process_execution_id)::text = (pf_process_execution.id)::text) AND (pf_to_do._deleted = false))))
  GROUP BY pf_process.id;
--> statement-breakpoint
CREATE VIEW public.pf_process_its_no_drafts AS
 SELECT pf_process.id,
    (NOT (EXISTS ( SELECT 1
           FROM (public.pf_process_execution
             JOIN public.pf_process_state ON ((((pf_process_execution.process_state_id)::text = (pf_process_state.id)::text) AND (pf_process_state._deleted = false))))
          WHERE (((pf_process_state.process_id)::text = (pf_process.id)::text) AND (pf_process_execution._deleted = false))))) AS no_drafts
   FROM public.pf_process;
--> statement-breakpoint
CREATE TABLE public.pf_step (
    id character varying(41) NOT NULL,
    name public.citext NOT NULL,
    path character varying(2048) NOT NULL,
    purpose public.citext NOT NULL,
    process_id character varying(41) NOT NULL,
    role_id character varying(41),
    form_fields integer,
    phase_id character varying(41),
    sla_value integer,
    sla_unit character varying(16),
    sla_warning integer,
    has_for_each boolean DEFAULT false NOT NULL,
    embedded boolean DEFAULT false NOT NULL,
    retry_limit integer,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE VIEW public.pf_step_its_can_start_process AS
 SELECT pf_step.id,
    (NOT (EXISTS ( SELECT 1
           FROM public.pf_flow
          WHERE (((pf_flow.target_step)::text = (pf_step.id)::text) AND (pf_flow._deleted = false))))) AS can_start_process
   FROM public.pf_step;
--> statement-breakpoint
CREATE VIEW public.pf_process_its_start_step AS
 SELECT pf_process.id,
    ( SELECT pf_step.id
           FROM (public.pf_step
             JOIN public.pf_step_its_can_start_process ON (((pf_step.id)::text = (pf_step_its_can_start_process.id)::text)))
          WHERE (((pf_step.process_id)::text = (pf_process.id)::text) AND (pf_step_its_can_start_process.can_start_process = true) AND (pf_step._deleted = false))
         LIMIT 1) AS start_step
   FROM public.pf_process;
--> statement-breakpoint
CREATE VIEW public.pf_process_state_its_is_draft AS
 SELECT pf_process_state.id,
    (NOT (EXISTS ( SELECT 1
           FROM public.pf_process_execution
          WHERE (((pf_process_execution.process_state_id)::text = (pf_process_state.id)::text) AND (pf_process_execution._deleted = false))))) AS is_draft
   FROM public.pf_process_state;
--> statement-breakpoint
CREATE TABLE public.pf_process_visibility (
    id character varying(41) NOT NULL,
    process_id character varying(41) NOT NULL,
    replication_scope character varying(64) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_provider_user (
    id character varying(41) NOT NULL,
    user_id character varying(41) NOT NULL,
    email character varying(320) NOT NULL,
    name public.citext NOT NULL,
    first_name public.citext NOT NULL,
    last_name public.citext NOT NULL,
    picture character varying(1024) NOT NULL,
    locale character varying(35) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT first_name_length_check CHECK ((length((first_name)::text) <= 128)),
    CONSTRAINT last_name_length_check CHECK ((length((last_name)::text) <= 128)),
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE TABLE public.pf_provider_user_role (
    id character varying(41) NOT NULL,
    provider_user_id character varying(41) NOT NULL,
    role_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_public_completion_invitation_attempt (
    id character varying(41) NOT NULL,
    to_do_id character varying(41) NOT NULL,
    email character varying(320) NOT NULL,
    provider_message_id character varying(256),
    provider_sent_to public.citext,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    delivery_status character varying(32),
    delivery_event_id character varying(256),
    delivery_failure_kind character varying(64),
    delivery_failure_reason public.citext
);
--> statement-breakpoint
CREATE TABLE public.pf_queue_job_lifecycle (
    id character varying(41) NOT NULL,
    queue character varying(512) NOT NULL,
    job_id character varying(1024) NOT NULL,
    job_lifecycle jsonb NOT NULL,
    terminal_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_registration_session (
    id character varying(41) NOT NULL,
    registration_session_token_hash character varying(64) NOT NULL,
    invitation_id character varying(41) NOT NULL,
    registration_link_generation integer NOT NULL,
    registration_session_expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_role (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    name public.citext NOT NULL,
    path character varying(2048) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT name_length_check CHECK ((length((name)::text) <= 1024))
);
--> statement-breakpoint
CREATE TABLE public.pf_role_responsibility (
    id character varying(41) NOT NULL,
    process_id character varying(41) NOT NULL,
    role_id character varying(41) NOT NULL,
    responsibility public.citext NOT NULL,
    responsibility_order integer NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_scheduled_flow (
    id character varying(41) NOT NULL,
    process_execution_id character varying(41) NOT NULL,
    source_step character varying(41) NOT NULL,
    target_step character varying(41),
    scheduled_at timestamp without time zone,
    for_each_barrier boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    completed_by_role character varying(41)
);
--> statement-breakpoint
CREATE TABLE public.pf_secret_generation (
    id character varying(41) NOT NULL,
    delegation_id character varying(41) NOT NULL,
    secret_verifier character varying(64) NOT NULL,
    secret_issued_at timestamp without time zone NOT NULL,
    secret_expires_at timestamp without time zone NOT NULL,
    secret_revoked_at timestamp without time zone,
    secret_last_used_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    parent_secret_generation character varying(41)
);
--> statement-breakpoint
CREATE TABLE public.pf_step_document_store (
    id character varying(41) NOT NULL,
    step_id character varying(41) NOT NULL,
    document_store_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_step_supporting_role (
    id character varying(41) NOT NULL,
    step_id character varying(41) NOT NULL,
    role_id character varying(41) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_task_deadline (
    id character varying(41) NOT NULL,
    owner_to_do character varying(41) NOT NULL,
    flow_id character varying(41) NOT NULL,
    deadline_name character varying(100) NOT NULL,
    scheduled_at timestamp without time zone NOT NULL,
    triggered_at timestamp without time zone,
    disarmed_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL,
    interrupting boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_user (
    id character varying(41) NOT NULL,
    provider character varying(128) NOT NULL,
    sub character varying(256) NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_user_settings (
    id character varying(41) NOT NULL,
    user_id character varying(41) NOT NULL,
    notification_preference jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.pf_weekly_schedule (
    id character varying(41) NOT NULL,
    org_unit_id character varying(41) NOT NULL,
    day_of_week integer NOT NULL,
    time_ranges jsonb NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL,
    updated_at timestamp without time zone DEFAULT now() NOT NULL,
    created_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    updated_by text DEFAULT 'SYSTEM'::character varying NOT NULL,
    _deleted boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_audit_event
    ADD CONSTRAINT pf_audit_event_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_calendar_period
    ADD CONSTRAINT pf_calendar_period_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_completed_job
    ADD CONSTRAINT pf_completed_job_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_date_exception
    ADD CONSTRAINT pf_date_exception_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation_history
    ADD CONSTRAINT pf_delegation_history_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation
    ADD CONSTRAINT pf_delegation_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_document_store
    ADD CONSTRAINT pf_document_store_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_external_participant
    ADD CONSTRAINT pf_external_participant_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_file
    ADD CONSTRAINT pf_file_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_flow
    ADD CONSTRAINT pf_flow_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_holiday_instance
    ADD CONSTRAINT pf_holiday_instance_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_invitation
    ADD CONSTRAINT pf_invitation_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_invitation_role
    ADD CONSTRAINT pf_invitation_role_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_job_queue
    ADD CONSTRAINT pf_job_queue_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_not_started_job
    ADD CONSTRAINT pf_not_started_job_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_oauth_client
    ADD CONSTRAINT pf_oauth_client_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_oauth_provider
    ADD CONSTRAINT pf_oauth_provider_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_oauth_storage
    ADD CONSTRAINT pf_oauth_storage_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_org_unit
    ADD CONSTRAINT pf_org_unit_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_passkey_credential
    ADD CONSTRAINT pf_passkey_credential_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_permitted_client_role
    ADD CONSTRAINT pf_permitted_client_role_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_permitted_role
    ADD CONSTRAINT pf_permitted_role_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_phase
    ADD CONSTRAINT pf_phase_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_execution
    ADD CONSTRAINT pf_process_execution_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process
    ADD CONSTRAINT pf_process_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_state
    ADD CONSTRAINT pf_process_state_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_visibility
    ADD CONSTRAINT pf_process_visibility_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_provider_user
    ADD CONSTRAINT pf_provider_user_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_provider_user_role
    ADD CONSTRAINT pf_provider_user_role_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_public_completion_invitation_attempt
    ADD CONSTRAINT pf_public_completion_invitation_attempt_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_queue_job_lifecycle
    ADD CONSTRAINT pf_queue_job_lifecycle_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_registration_session
    ADD CONSTRAINT pf_registration_session_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_role
    ADD CONSTRAINT pf_role_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_role_responsibility
    ADD CONSTRAINT pf_role_responsibility_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_scheduled_flow
    ADD CONSTRAINT pf_scheduled_flow_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_secret_generation
    ADD CONSTRAINT pf_secret_generation_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step_document_store
    ADD CONSTRAINT pf_step_document_store_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step
    ADD CONSTRAINT pf_step_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step_supporting_role
    ADD CONSTRAINT pf_step_supporting_role_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_task_deadline
    ADD CONSTRAINT pf_task_deadline_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_user
    ADD CONSTRAINT pf_user_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_user_settings
    ADD CONSTRAINT pf_user_settings_pkey PRIMARY KEY (id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_weekly_schedule
    ADD CONSTRAINT pf_weekly_schedule_pkey PRIMARY KEY (id);
--> statement-breakpoint
CREATE INDEX pf_audit_event_updated_at_id_idx ON public.pf_audit_event USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_calendar_period_kinddateidx_idx ON public.pf_calendar_period USING btree (period_kind, period_start, period_end) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_calendar_period_orgunitidx_idx ON public.pf_calendar_period USING btree (org_unit_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_calendar_period_updated_at_id_idx ON public.pf_calendar_period USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_completed_job_job_id_ix_idx ON public.pf_completed_job USING btree (queue, job_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_completed_job_updated_at_id_idx ON public.pf_completed_job USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_date_exception_orgunitdateidx_idx ON public.pf_date_exception USING btree (org_unit_id, exception_date) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_date_exception_updated_at_id_idx ON public.pf_date_exception USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_delegation_history_updated_at_id_idx ON public.pf_delegation_history USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_delegation_ownernameidx_idx ON public.pf_delegation USING btree (owner_provider_user, active_delegation_name) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_delegation_updated_at_id_idx ON public.pf_delegation USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_document_store_pathidx_idx ON public.pf_document_store USING btree (path) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_document_store_updated_at_id_idx ON public.pf_document_store USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_external_participant_emailidx_idx ON public.pf_external_participant USING btree (email) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_external_participant_updated_at_id_idx ON public.pf_external_participant USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_file_updated_at_id_idx ON public.pf_file USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_flow_flowkeyidx_idx ON public.pf_flow USING btree (flow_key) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_flow_sourcetargetidx_idx ON public.pf_flow USING btree (source_step, target_step) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_flow_targetidx_idx ON public.pf_flow USING btree (target_step) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_flow_updated_at_id_idx ON public.pf_flow USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_holiday_instance_orgunittitleidx_idx ON public.pf_holiday_instance USING btree (org_unit_id, holiday_title) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_holiday_instance_updated_at_id_idx ON public.pf_holiday_instance USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_invitation_emailidx_idx ON public.pf_invitation USING btree (email) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_invitation_invitationididx_idx ON public.pf_invitation USING btree (invitation_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_invitation_pendingemailidx_idx ON public.pf_invitation USING btree (invitation_pending_email) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_invitation_registrationtokenhashidx_idx ON public.pf_invitation USING btree (registration_token_hash) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_invitation_role_invitationroleidx_idx ON public.pf_invitation_role USING btree (invitation_id, role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_invitation_role_updated_at_id_idx ON public.pf_invitation_role USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_invitation_statusidx_idx ON public.pf_invitation USING btree (invitation_status) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_invitation_updated_at_id_idx ON public.pf_invitation USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_job_queue_ready_idx_idx ON public.pf_job_queue USING btree (queue, locked_until, job_attempts, available_at) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_job_queue_updated_at_id_idx ON public.pf_job_queue USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_not_started_job_job_id_ix_idx ON public.pf_not_started_job USING btree (queue, job_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_not_started_job_updated_at_id_idx ON public.pf_not_started_job USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_oauth_client_clientididx_idx ON public.pf_oauth_client USING btree (client_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_oauth_client_updated_at_id_idx ON public.pf_oauth_client USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_oauth_provider_nameidx_idx ON public.pf_oauth_provider USING btree (provider_name) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_oauth_provider_updated_at_id_idx ON public.pf_oauth_provider USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_oauth_storage_keyidx_idx ON public.pf_oauth_storage USING btree (oauth_key);
--> statement-breakpoint
CREATE INDEX pf_oauth_storage_updated_at_id_idx ON public.pf_oauth_storage USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_org_unit_pathidx_idx ON public.pf_org_unit USING btree (path) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_org_unit_updated_at_id_idx ON public.pf_org_unit USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_passkey_credential_credentialidx_idx ON public.pf_passkey_credential USING btree (passkey_credential_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_passkey_credential_updated_at_id_idx ON public.pf_passkey_credential USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_permitted_client_role_oauthclientroleidx_idx ON public.pf_permitted_client_role USING btree (oauth_client_id, role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_permitted_client_role_updated_at_id_idx ON public.pf_permitted_client_role USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_permitted_role_provideruserroleidx_idx ON public.pf_permitted_role USING btree (provider_user_id, role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_permitted_role_updated_at_id_idx ON public.pf_permitted_role USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_phase_pathidx_idx ON public.pf_phase USING btree (path) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_phase_updated_at_id_idx ON public.pf_phase USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_process_execution_processstateidx_idx ON public.pf_process_execution USING btree (process_state_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_process_execution_updated_at_id_idx ON public.pf_process_execution USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_process_pathidx_idx ON public.pf_process USING btree (path) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_process_state_processidx_idx ON public.pf_process_state USING btree (process_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_process_state_updated_at_id_idx ON public.pf_process_state USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_process_updated_at_id_idx ON public.pf_process USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_process_visibility_scopeprocessidx_idx ON public.pf_process_visibility USING btree (replication_scope, process_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_process_visibility_updated_at_id_idx ON public.pf_process_visibility USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_provider_user_emailidx_idx ON public.pf_provider_user USING btree (email) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_provider_user_role_provideruserroleidx_idx ON public.pf_provider_user_role USING btree (provider_user_id, role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_provider_user_role_roleidx_idx ON public.pf_provider_user_role USING btree (role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_provider_user_role_updated_at_id_idx ON public.pf_provider_user_role USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_provider_user_updated_at_id_idx ON public.pf_provider_user USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_provider_user_user_unique_idx ON public.pf_provider_user USING btree (user_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_public_completion_invitation_attempt_todoidx_idx ON public.pf_public_completion_invitation_attempt USING btree (to_do_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_public_completion_invitation_attempt_updated_at_id_idx ON public.pf_public_completion_invitation_attempt USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_queue_job_lifecycle_job_id_ix_idx ON public.pf_queue_job_lifecycle USING btree (queue, job_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_queue_job_lifecycle_terminal_idx_idx ON public.pf_queue_job_lifecycle USING btree (terminal_at) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_queue_job_lifecycle_updated_at_id_idx ON public.pf_queue_job_lifecycle USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_registration_session_invitationidx_idx ON public.pf_registration_session USING btree (invitation_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_registration_session_tokenhashidx_idx ON public.pf_registration_session USING btree (registration_session_token_hash) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_registration_session_updated_at_id_idx ON public.pf_registration_session USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_role_orgunitunameidx_idx ON public.pf_role USING btree (org_unit_id, name) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_role_pathidx_idx ON public.pf_role USING btree (path) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_role_responsibility_processroleidx_idx ON public.pf_role_responsibility USING btree (process_id, role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_role_responsibility_updated_at_id_idx ON public.pf_role_responsibility USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_role_updated_at_id_idx ON public.pf_role USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_scheduled_flow_updated_at_id_idx ON public.pf_scheduled_flow USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_secret_generation_delegationidx_idx ON public.pf_secret_generation USING btree (delegation_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_secret_generation_updated_at_id_idx ON public.pf_secret_generation USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_secret_generation_verifieridx_idx ON public.pf_secret_generation USING btree (secret_verifier) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_step_document_store_stepdocstoreidx_idx ON public.pf_step_document_store USING btree (step_id, document_store_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_step_document_store_updated_at_id_idx ON public.pf_step_document_store USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_step_pathidx_idx ON public.pf_step USING btree (path) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_step_processidx_idx ON public.pf_step USING btree (process_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_step_supporting_role_steproleidx_idx ON public.pf_step_supporting_role USING btree (step_id, role_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_step_supporting_role_updated_at_id_idx ON public.pf_step_supporting_role USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_step_updated_at_id_idx ON public.pf_step USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_task_deadline_activationname_idx ON public.pf_task_deadline USING btree (owner_to_do, deadline_name) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_task_deadline_updated_at_id_idx ON public.pf_task_deadline USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_to_do_executionidx_idx ON public.pf_to_do USING btree (process_execution_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_to_do_updated_at_id_idx ON public.pf_to_do USING btree (updated_at, id);
--> statement-breakpoint
CREATE INDEX pf_user_settings_updated_at_id_idx ON public.pf_user_settings USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_user_settings_user_unique_idx ON public.pf_user_settings USING btree (user_id) WHERE (_deleted = false);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_user_uniquesub_idx ON public.pf_user USING btree (provider, sub) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_user_updated_at_id_idx ON public.pf_user USING btree (updated_at, id);
--> statement-breakpoint
CREATE UNIQUE INDEX pf_weekly_schedule_orgunitdayidx_idx ON public.pf_weekly_schedule USING btree (org_unit_id, day_of_week) WHERE (_deleted = false);
--> statement-breakpoint
CREATE INDEX pf_weekly_schedule_updated_at_id_idx ON public.pf_weekly_schedule USING btree (updated_at, id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_calendar_period
    ADD CONSTRAINT pf_calendar_period_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_date_exception
    ADD CONSTRAINT pf_date_exception_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation_history
    ADD CONSTRAINT "pf_delegation_history_2QZ7I50llp5D_fkey" FOREIGN KEY (secret_generation_id) REFERENCES public.pf_secret_generation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation_history
    ADD CONSTRAINT "pf_delegation_history_EZXbuAGybiCJ_fkey" FOREIGN KEY (actor_provider_user) REFERENCES public.pf_provider_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation_history
    ADD CONSTRAINT "pf_delegation_history_JMUtqxSKg9mN_fkey" FOREIGN KEY (actor_secret_generation) REFERENCES public.pf_secret_generation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation_history
    ADD CONSTRAINT pf_delegation_history_actor_delegation_pf_delegation_id_fkey FOREIGN KEY (actor_delegation) REFERENCES public.pf_delegation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation_history
    ADD CONSTRAINT pf_delegation_history_delegation_id_pf_delegation_id_fkey FOREIGN KEY (delegation_id) REFERENCES public.pf_delegation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_delegation
    ADD CONSTRAINT pf_delegation_owner_provider_user_pf_provider_user_id_fkey FOREIGN KEY (owner_provider_user) REFERENCES public.pf_provider_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_document_store
    ADD CONSTRAINT pf_document_store_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_file
    ADD CONSTRAINT pf_file_document_store_id_pf_document_store_id_fk FOREIGN KEY (document_store_id) REFERENCES public.pf_document_store(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_flow
    ADD CONSTRAINT pf_flow_source_step_pf_step_id_fk FOREIGN KEY (source_step) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_flow
    ADD CONSTRAINT pf_flow_target_step_pf_step_id_fk FOREIGN KEY (target_step) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_holiday_instance
    ADD CONSTRAINT pf_holiday_instance_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_invitation
    ADD CONSTRAINT "pf_invitation_70jaAQUOzSQP_fkey" FOREIGN KEY (accepted_by_provider_user) REFERENCES public.pf_provider_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_invitation_role
    ADD CONSTRAINT pf_invitation_role_invitation_id_pf_invitation_id_fk FOREIGN KEY (invitation_id) REFERENCES public.pf_invitation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_invitation_role
    ADD CONSTRAINT pf_invitation_role_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_org_unit
    ADD CONSTRAINT pf_org_unit_parent_org_unit_pf_org_unit_id_fk FOREIGN KEY (parent_org_unit) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_passkey_credential
    ADD CONSTRAINT pf_passkey_credential_user_id_pf_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.pf_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_permitted_client_role
    ADD CONSTRAINT pf_permitted_client_role_oauth_client_id_pf_oauth_client_id_fk FOREIGN KEY (oauth_client_id) REFERENCES public.pf_oauth_client(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_permitted_client_role
    ADD CONSTRAINT pf_permitted_client_role_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_permitted_role
    ADD CONSTRAINT pf_permitted_role_provider_user_id_pf_provider_user_id_fk FOREIGN KEY (provider_user_id) REFERENCES public.pf_provider_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_permitted_role
    ADD CONSTRAINT pf_permitted_role_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_phase
    ADD CONSTRAINT pf_phase_process_id_pf_process_id_fk FOREIGN KEY (process_id) REFERENCES public.pf_process(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_execution
    ADD CONSTRAINT pf_process_execution_process_state_id_pf_process_state_id_fk FOREIGN KEY (process_state_id) REFERENCES public.pf_process_state(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process
    ADD CONSTRAINT pf_process_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_state
    ADD CONSTRAINT pf_process_state_process_id_pf_process_id_fk FOREIGN KEY (process_id) REFERENCES public.pf_process(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_state
    ADD CONSTRAINT pf_process_state_start_step_pf_step_id_fk FOREIGN KEY (start_step) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_state
    ADD CONSTRAINT pf_process_state_started_by_external_participant_pf_external_pa FOREIGN KEY (started_by_external_participant) REFERENCES public.pf_external_participant(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_state
    ADD CONSTRAINT pf_process_state_started_by_role_pf_role_id_fk FOREIGN KEY (started_by_role) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_state
    ADD CONSTRAINT pf_process_state_started_by_user_pf_user_id_fk FOREIGN KEY (started_by_user) REFERENCES public.pf_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_process_visibility
    ADD CONSTRAINT pf_process_visibility_process_id_pf_process_id_fkey FOREIGN KEY (process_id) REFERENCES public.pf_process(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_provider_user
    ADD CONSTRAINT pf_provider_user_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_provider_user_role
    ADD CONSTRAINT pf_provider_user_role_provider_user_id_pf_provider_user_id_fk FOREIGN KEY (provider_user_id) REFERENCES public.pf_provider_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_provider_user_role
    ADD CONSTRAINT pf_provider_user_role_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_provider_user
    ADD CONSTRAINT pf_provider_user_user_id_pf_user_id_fk FOREIGN KEY (user_id) REFERENCES public.pf_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_public_completion_invitation_attempt
    ADD CONSTRAINT pf_public_completion_invitation_attempt_to_do_id_pf_to_do_id_fk FOREIGN KEY (to_do_id) REFERENCES public.pf_to_do(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_registration_session
    ADD CONSTRAINT pf_registration_session_invitation_id_pf_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES public.pf_invitation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_role
    ADD CONSTRAINT pf_role_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_role_responsibility
    ADD CONSTRAINT pf_role_responsibility_process_id_pf_process_id_fk FOREIGN KEY (process_id) REFERENCES public.pf_process(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_role_responsibility
    ADD CONSTRAINT pf_role_responsibility_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_scheduled_flow
    ADD CONSTRAINT pf_scheduled_flow_completed_by_role_pf_role_id_fk FOREIGN KEY (completed_by_role) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_scheduled_flow
    ADD CONSTRAINT pf_scheduled_flow_process_execution_id_pf_process_execution_id_ FOREIGN KEY (process_execution_id) REFERENCES public.pf_process_execution(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_scheduled_flow
    ADD CONSTRAINT pf_scheduled_flow_source_step_pf_step_id_fk FOREIGN KEY (source_step) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_scheduled_flow
    ADD CONSTRAINT pf_scheduled_flow_target_step_pf_step_id_fk FOREIGN KEY (target_step) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_secret_generation
    ADD CONSTRAINT "pf_secret_generation_OttE6bv53SLw_fkey" FOREIGN KEY (parent_secret_generation) REFERENCES public.pf_secret_generation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_secret_generation
    ADD CONSTRAINT pf_secret_generation_delegation_id_pf_delegation_id_fkey FOREIGN KEY (delegation_id) REFERENCES public.pf_delegation(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step_document_store
    ADD CONSTRAINT pf_step_document_store_document_store_id_pf_document_store_id_f FOREIGN KEY (document_store_id) REFERENCES public.pf_document_store(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step_document_store
    ADD CONSTRAINT pf_step_document_store_step_id_pf_step_id_fk FOREIGN KEY (step_id) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step
    ADD CONSTRAINT pf_step_phase_id_pf_phase_id_fk FOREIGN KEY (phase_id) REFERENCES public.pf_phase(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step
    ADD CONSTRAINT pf_step_process_id_pf_process_id_fk FOREIGN KEY (process_id) REFERENCES public.pf_process(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step
    ADD CONSTRAINT pf_step_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step_supporting_role
    ADD CONSTRAINT pf_step_supporting_role_role_id_pf_role_id_fk FOREIGN KEY (role_id) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_step_supporting_role
    ADD CONSTRAINT pf_step_supporting_role_step_id_pf_step_id_fk FOREIGN KEY (step_id) REFERENCES public.pf_step(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_task_deadline
    ADD CONSTRAINT pf_task_deadline_flow_id_pf_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.pf_flow(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_task_deadline
    ADD CONSTRAINT pf_task_deadline_owner_to_do_pf_to_do_id_fkey FOREIGN KEY (owner_to_do) REFERENCES public.pf_to_do(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_assigned_to_provider_user_pf_provider_user_id_fk FOREIGN KEY (assigned_to_provider_user) REFERENCES public.pf_provider_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_completed_by_external_participant_pf_external_particip FOREIGN KEY (completed_by_external_participant) REFERENCES public.pf_external_participant(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_completed_by_role_pf_role_id_fk FOREIGN KEY (completed_by_role) REFERENCES public.pf_role(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_completed_by_user_pf_user_id_fk FOREIGN KEY (completed_by_user) REFERENCES public.pf_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_flow_id_pf_flow_id_fk FOREIGN KEY (flow_id) REFERENCES public.pf_flow(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_to_do
    ADD CONSTRAINT pf_to_do_process_execution_id_pf_process_execution_id_fk FOREIGN KEY (process_execution_id) REFERENCES public.pf_process_execution(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_user_settings
    ADD CONSTRAINT pf_user_settings_user_id_pf_user_id_fk FOREIGN KEY (user_id) REFERENCES public.pf_user(id);
--> statement-breakpoint
ALTER TABLE ONLY public.pf_weekly_schedule
    ADD CONSTRAINT pf_weekly_schedule_org_unit_id_pf_org_unit_id_fk FOREIGN KEY (org_unit_id) REFERENCES public.pf_org_unit(id);
--> statement-breakpoint
CREATE FUNCTION public.pf_delegation_history_lock_lineage() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- A replacement is also an invalidation, even without updating the generation.
  IF NEW.delegation_event = 'replaced' THEN
    PERFORM id FROM pf_secret_generation WHERE id = NEW.secret_generation_id FOR UPDATE;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.pf_secret_generation_check_lineage() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  ancestor_ids varchar(41)[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Secret Generation history must be retained';
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.delegation_id IS DISTINCT FROM OLD.delegation_id
      OR NEW.parent_secret_generation IS DISTINCT FROM OLD.parent_secret_generation THEN
      RAISE EXCEPTION 'Secret Generation lineage is immutable';
    END IF;
  ELSIF NEW.parent_secret_generation IS NOT NULL THEN
    -- Lineage is immutable. Lock its base rows (not the recursive CTE), then
    -- each mutable validity dependency in order. Separate statements ensure
    -- validation sees commits we waited for under READ COMMITTED.
    WITH RECURSIVE ancestry AS (
      SELECT id, parent_secret_generation FROM pf_secret_generation WHERE id = NEW.parent_secret_generation
      UNION
      SELECT parent.id, parent.parent_secret_generation FROM pf_secret_generation parent
      JOIN ancestry child ON parent.id = child.parent_secret_generation
    ), locked AS (
      SELECT g.id FROM pf_secret_generation g JOIN ancestry a ON a.id = g.id
      ORDER BY g.id FOR UPDATE OF g
    )
    SELECT array_agg(id) INTO ancestor_ids FROM locked;

    PERFORM d.id FROM pf_delegation d
    WHERE d.id IN (SELECT delegation_id FROM pf_secret_generation WHERE id = ANY(ancestor_ids))
    ORDER BY d.id FOR SHARE OF d;
    PERFORM p.id FROM pf_provider_user p
    WHERE p.id IN (
      SELECT owner_provider_user FROM pf_delegation
      WHERE id IN (SELECT delegation_id FROM pf_secret_generation WHERE id = ANY(ancestor_ids))
    ) ORDER BY p.id FOR SHARE OF p;
    PERFORM u.id FROM pf_user u
    WHERE u.id IN (
      SELECT user_id FROM pf_provider_user WHERE id IN (
        SELECT owner_provider_user FROM pf_delegation
        WHERE id IN (SELECT delegation_id FROM pf_secret_generation WHERE id = ANY(ancestor_ids))
      )
    ) ORDER BY u.id FOR SHARE OF u;

    IF NEW.parent_secret_generation = NEW.id
      OR NOT EXISTS (SELECT 1 FROM pf_secret_generation WHERE id = NEW.parent_secret_generation)
      OR NEW.secret_expires_at <= NEW.secret_issued_at
      OR EXISTS (
        WITH RECURSIVE ancestry AS (
          SELECT * FROM pf_secret_generation WHERE id = NEW.parent_secret_generation
          UNION
          SELECT parent.* FROM pf_secret_generation parent
          JOIN ancestry child ON parent.id = child.parent_secret_generation
        )
        SELECT 1 FROM ancestry a
        LEFT JOIN pf_delegation d ON d.id = a.delegation_id
        LEFT JOIN pf_provider_user p ON p.id = d.owner_provider_user
        LEFT JOIN pf_user u ON u.id = p.user_id
        WHERE a.id = NEW.id OR a.delegation_id = NEW.delegation_id
          OR a._deleted OR a.secret_revoked_at IS NOT NULL
          OR a.secret_issued_at > NEW.secret_issued_at
          OR a.secret_expires_at <= NEW.secret_issued_at
          OR a.secret_expires_at < NEW.secret_expires_at
          OR d.id IS NULL OR d._deleted OR d.secret_revoked_at IS NOT NULL
          OR p.id IS NULL OR p._deleted OR u.id IS NULL OR u._deleted
          OR EXISTS (
            SELECT 1 FROM pf_delegation_history h
            WHERE h.secret_generation_id = a.id AND h.delegation_event = 'replaced'
          )
      ) THEN
      RAISE EXCEPTION 'Invalid Secret Generation lineage';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.updated_at = OLD.updated_at THEN
    NEW.updated_at = NOW();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER pf_calendar_period_updated_at_trigger BEFORE UPDATE ON public.pf_calendar_period FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_completed_job_updated_at_trigger BEFORE UPDATE ON public.pf_completed_job FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_date_exception_updated_at_trigger BEFORE UPDATE ON public.pf_date_exception FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_delegation_history_lineage BEFORE INSERT OR UPDATE ON public.pf_delegation_history FOR EACH ROW EXECUTE FUNCTION public.pf_delegation_history_lock_lineage();
--> statement-breakpoint
CREATE TRIGGER pf_delegation_history_updated_at_trigger BEFORE UPDATE ON public.pf_delegation_history FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_delegation_updated_at_trigger BEFORE UPDATE ON public.pf_delegation FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_document_store_updated_at_trigger BEFORE UPDATE ON public.pf_document_store FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_external_participant_updated_at_trigger BEFORE UPDATE ON public.pf_external_participant FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_file_updated_at_trigger BEFORE UPDATE ON public.pf_file FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_flow_updated_at_trigger BEFORE UPDATE ON public.pf_flow FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_holiday_instance_updated_at_trigger BEFORE UPDATE ON public.pf_holiday_instance FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_invitation_role_updated_at_trigger BEFORE UPDATE ON public.pf_invitation_role FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_invitation_updated_at_trigger BEFORE UPDATE ON public.pf_invitation FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_job_queue_updated_at_trigger BEFORE UPDATE ON public.pf_job_queue FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_not_started_job_updated_at_trigger BEFORE UPDATE ON public.pf_not_started_job FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_oauth_client_updated_at_trigger BEFORE UPDATE ON public.pf_oauth_client FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_oauth_provider_updated_at_trigger BEFORE UPDATE ON public.pf_oauth_provider FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_oauth_storage_updated_at_trigger BEFORE UPDATE ON public.pf_oauth_storage FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_org_unit_updated_at_trigger BEFORE UPDATE ON public.pf_org_unit FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_passkey_credential_updated_at_trigger BEFORE UPDATE ON public.pf_passkey_credential FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_permitted_client_role_updated_at_trigger BEFORE UPDATE ON public.pf_permitted_client_role FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_permitted_role_updated_at_trigger BEFORE UPDATE ON public.pf_permitted_role FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_phase_updated_at_trigger BEFORE UPDATE ON public.pf_phase FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_process_execution_updated_at_trigger BEFORE UPDATE ON public.pf_process_execution FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_process_state_updated_at_trigger BEFORE UPDATE ON public.pf_process_state FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_process_updated_at_trigger BEFORE UPDATE ON public.pf_process FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_provider_user_role_updated_at_trigger BEFORE UPDATE ON public.pf_provider_user_role FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_provider_user_updated_at_trigger BEFORE UPDATE ON public.pf_provider_user FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_public_completion_invitation_attempt_updated_at_trigger BEFORE UPDATE ON public.pf_public_completion_invitation_attempt FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_queue_job_lifecycle_updated_at_trigger BEFORE UPDATE ON public.pf_queue_job_lifecycle FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_registration_session_updated_at_trigger BEFORE UPDATE ON public.pf_registration_session FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_role_responsibility_updated_at_trigger BEFORE UPDATE ON public.pf_role_responsibility FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_role_updated_at_trigger BEFORE UPDATE ON public.pf_role FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_scheduled_flow_updated_at_trigger BEFORE UPDATE ON public.pf_scheduled_flow FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_lineage BEFORE INSERT OR DELETE OR UPDATE ON public.pf_secret_generation FOR EACH ROW EXECUTE FUNCTION public.pf_secret_generation_check_lineage();
--> statement-breakpoint
CREATE TRIGGER pf_secret_generation_updated_at_trigger BEFORE UPDATE ON public.pf_secret_generation FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_step_document_store_updated_at_trigger BEFORE UPDATE ON public.pf_step_document_store FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_step_updated_at_trigger BEFORE UPDATE ON public.pf_step FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_to_do_updated_at_trigger BEFORE UPDATE ON public.pf_to_do FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_user_settings_updated_at_trigger BEFORE UPDATE ON public.pf_user_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_user_updated_at_trigger BEFORE UPDATE ON public.pf_user FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
--> statement-breakpoint
CREATE TRIGGER pf_weekly_schedule_updated_at_trigger BEFORE UPDATE ON public.pf_weekly_schedule FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
