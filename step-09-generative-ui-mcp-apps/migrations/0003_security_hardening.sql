-- Deduplicate any pre-existing memberships before enforcing uniqueness per company and user.
delete from "member"
where rowid not in (
  select min(rowid)
  from "member"
  group by "organizationId", "userId"
);

create unique index if not exists "member_organizationId_userId_uidx"
  on "member" ("organizationId", "userId");

alter table "ssoProvider"
  add column "domainVerified" integer not null default 0;

create index if not exists "ssoProvider_domain_lower_idx"
  on "ssoProvider" (lower("domain"));
