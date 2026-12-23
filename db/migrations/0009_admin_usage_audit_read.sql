-- Admin read access to usage_ledger and audit_log (ORY-405). hub_app gets SELECT only, enforced by
-- forced row-level security: members see only their own usage; only active owners and admins see
-- organization-wide usage and the audit log. Writes stay exclusive to hub_events.

create index usage_ledger_org_time on usage_ledger (org_id, occurred_at desc, event_id desc);
create index audit_log_org_time on audit_log (org_id, occurred_at desc, event_id desc);
create index audit_log_org_type_time on audit_log (org_id, type, occurred_at desc, event_id desc);

create policy usage_ledger_read on usage_ledger for select to hub_app
  using (
    org_id = app_org()
    and (
      person_id = app_person()
      or exists (
        select 1 from person p
        where p.id = app_person()
          and p.org_id = app_org()
          and p.role in ('owner', 'admin')
          and p.removed_at is null
      )
    )
  );

create policy audit_log_read on audit_log for select to hub_app
  using (
    org_id = app_org()
    and exists (
      select 1 from person p
      where p.id = app_person()
        and p.org_id = app_org()
        and p.role in ('owner', 'admin')
        and p.removed_at is null
    )
  );

grant select on usage_ledger, audit_log to hub_app;
