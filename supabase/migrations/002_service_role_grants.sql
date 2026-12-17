-- The API reads and writes through the Supabase Data API with the service-role key.
-- Make service_role's table privileges explicit rather than relying on platform defaults.
-- anon and authenticated stay fully revoked (see 001_init.sql).
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Tables, sequences and functions created later by migrations get the same grants.
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
